import { Array as Arr, Config, Duration, Effect, Exit, FileSystem, Option, Path, Record as Rec, Schedule, Schema, Scope, Stream } from "effect"
import { testRegistry, type TestRegistry } from "effect-lib/portless/testing"
import type { HttpClient } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { SERVICE_NAME } from "../client/constants.ts"
import { request } from "./harness.ts"
import { TestPaths } from "./paths.ts"

export const KEY = "test-key"

const DICTATION_TIMEOUT = Duration.seconds(8)

// Endless 100 ms chunks of a quiet square wave, like a real microphone.
const MICROPHONE = String.raw`while :; do printf '\x00\x10\x00\xf0%.0s' $(seq 800); sleep 0.1; done`

const FAKES: Readonly<Record<string, string>> = {
  "pw-record": MICROPHONE,
  // Like the real wl-copy, exits once a forked holder serves the clipboard; the paste keystroke only gets the text while it lives.
  "wl-copy": `cat > "$STT_TYPED.clipboard"; sleep 2 </dev/null >/dev/null 2>&1 & echo $! > "$STT_TYPED.holder"`,
  wtype: `kill -0 "$(cat "$STT_TYPED.holder" 2>/dev/null)" 2>/dev/null && { cat "$STT_TYPED.clipboard" >> "$STT_TYPED"; printf '|' >> "$STT_TYPED"; }; exit 0`,
  "notify-send": `printf '%s: %s\\n' "$4" "$5" >> "$STT_NOTIFIED"`,
  systemctl: `echo "$*" >> "$STT_SYSTEMCTL"; [ "$2" = is-active ] && { echo inactive; exit 3; }; exit 0`,
  hyprctl: "exit 0",
  uv: `echo "$*" >> "$STT_UV"`,
  // The GPU's memory as "used, total" MiB from $STT_GPU; no such file reads as a machine without an NVIDIA driver.
  "nvidia-smi": `cat "$STT_GPU" 2>/dev/null || exit 9`,
}

export interface Run {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

const DictationReply = Schema.Struct({ state: Schema.String })

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))

// Added to the environment the CLI inherits; an empty variable counts as unset.
export type Env = Readonly<Record<string, string>>

// An isolated home: its own stt home, systemd units, portless registry, and fake tools first on PATH.
export interface Sandbox {
  readonly dir: string
  readonly bin: string
  readonly portless: TestRegistry
  readonly path: (...parts: ReadonlyArray<string>) => string
  // Replaces a fake tool with a shell script.
  readonly script: (name: string, body: string) => Effect.Effect<void>
  // A file in the sandbox, empty when it does not exist.
  readonly read: (name: string) => Effect.Effect<string>
  readonly write: (name: string, content: string) => Effect.Effect<void>
  // A JSON file in the sandbox, parsed.
  readonly readJson: (name: string) => Effect.Effect<Schema.Json>
  // A WAV of the raw PCM fixture, written to `<fixture>.wav` in the sandbox; returns its path.
  readonly fixtureWav: (fixture: string) => Effect.Effect<string>
  readonly stt: (...args: ReadonlyArray<string>) => Effect.Effect<Run>
  // Runs the CLI and dies with its stderr unless it exits 0.
  readonly sttOk: (...args: ReadonlyArray<string>) => Effect.Effect<Run>
  // Starts `stt serve` and returns the URL it registered at.
  readonly startServer: Effect.Effect<string>
  readonly stopServer: Effect.Effect<void>
  readonly serverUrl: () => string
  // What the server's dictation is doing: idle, recording or transcribing.
  readonly dictationState: Effect.Effect<string, never, HttpClient.HttpClient>
  // Starts a dictation, lets it record for `ms`, stops it and waits until it is transcribed, pasted and saved.
  readonly dictate: (ms?: number) => Effect.Effect<void, never, HttpClient.HttpClient>
  readonly dictationDone: Effect.Effect<void, never, HttpClient.HttpClient>
}

// Runs `command` to the end, with its output.
const runToEnd = Effect.fn("sandbox.runToEnd")(function* (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"], command: ChildProcess.Command) {
  const handle = yield* spawner.spawn(command)
  const [stdout, stderr, code] = yield* Effect.all(
    [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
    { concurrency: "unbounded" }
  )
  const run: Run = { code, stdout, stderr }
  return run
}, Effect.scoped)

export const makeSandbox = Effect.fn("sandbox.make")(function* (extraEnv: Env = {}) {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const scope = yield* Scope.Scope
  const testPaths = yield* TestPaths
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "stt-test-" })
  const path = (...parts: ReadonlyArray<string>) => paths.join(dir, ...parts)
  const bin = path("bin")
  const portless = testRegistry(path("portless"))
  const inheritedPath = yield* Config.String("PATH").pipe(Config.withDefault(""))
  const env: Env = {
    // A real session's display and server must not leak in.
    WAYLAND_DISPLAY: "",
    STT_SERVER_URL: "",
    PATH: `${bin}:${inheritedPath}`,
    HOME: path("home"),
    ...portless.env,
    STT_HOME: path("stt"),
    // systemd units and the credentials vault are found through these, so the real ones must not leak in.
    XDG_CONFIG_HOME: path("home", ".config"),
    XDG_RUNTIME_DIR: path("runtime"),
    STT_TYPED: path("typed"),
    STT_NOTIFIED: path("notified"),
    STT_SYSTEMCTL: path("systemctl"),
    STT_UV: path("uv"),
    STT_GPU: path("gpu"),
    OPENROUTER_API_KEY: KEY,
    ...extraEnv,
  }

  const script = (name: string, body: string) =>
    fs.writeFileString(paths.join(bin, name), `#!/bin/sh\n${body}\n`).pipe(Effect.andThen(fs.chmod(paths.join(bin, name), 0o755)), Effect.orDie)

  yield* Effect.forEach(["bin", "runtime", "stt/run", "home/.config/hypr"], (directory) => fs.makeDirectory(path(directory), { recursive: true }))
  yield* Effect.forEach(Rec.toEntries(FAKES), ([name, body]) => script(name, body))

  const cli = (args: ReadonlyArray<string>) => ChildProcess.make("bun", [testPaths.cli, ...args], { env, extendEnv: true, stdin: "ignore" })
  const stt = (...args: ReadonlyArray<string>) => runToEnd(spawner, cli(args)).pipe(Effect.orDie)

  const sttOk = Effect.fn("sandbox.sttOk")(function* (...args: ReadonlyArray<string>) {
    const run = yield* stt(...args)
    if (run.code !== 0) {
      return yield* Effect.die(`stt ${Arr.join(args, " ")} exited with ${run.code}: ${run.stderr}`)
    }
    return run
  })

  let server: Option.Option<Scope.Closeable> = Option.none()
  let serverUrl = ""

  const stopServer = Effect.gen(function* () {
    if (Option.isSome(server)) {
      yield* Scope.close(server.value, Exit.void)
      server = Option.none()
    }
  })
  yield* Scope.addFinalizer(scope, stopServer)

  const startServer = Effect.gen(function* () {
    const serverScope = yield* Scope.make()
    server = Option.some(serverScope)
    yield* spawner
      .spawn(ChildProcess.make("bun", [testPaths.cli, "serve"], { env, extendEnv: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" }))
      .pipe(Scope.provide(serverScope))
    serverUrl = yield* portless.waitForService(SERVICE_NAME)
    return serverUrl
  }).pipe(Effect.orDie)

  const dictationState = Effect.gen(function* () {
    const reply = yield* request(new URL("/v1/dictation", serverUrl).href)
    const decoded = yield* Schema.decodeUnknownEffect(DictationReply)(reply.body)
    return decoded.state
  }).pipe(Effect.orDie)

  const dictationDone = dictationState.pipe(
    Effect.repeat({ schedule: Schedule.spaced("25 millis"), until: (state) => state === "idle" }),
    Effect.timeoutOrElse({ duration: DICTATION_TIMEOUT, orElse: () => Effect.die("the dictation did not finish") }),
    Effect.asVoid
  )

  const dictate = Effect.fn("sandbox.dictate")(function* (ms: number = 400) {
    yield* sttOk("toggle")
    yield* Effect.sleep(Duration.millis(ms))
    yield* stt("toggle")
    yield* dictationDone
  })

  const read = (name: string) => fs.readFileString(path(name)).pipe(Effect.orElseSucceed(() => ""))

  const fixtureWav = Effect.fn("sandbox.fixtureWav")(function* (name: string) {
    const target = path(`${name}.wav`)
    const convert = ChildProcess.make("ffmpeg", ["-loglevel", "error", "-f", "s16le", "-ar", "16000", "-ac", "1", "-i", testPaths.fixture(name), target], {
      stdin: "ignore",
    })
    const code = yield* spawner.exitCode(convert)
    if (code !== 0) {
      return yield* Effect.die(`ffmpeg could not convert ${name}`)
    }
    return target
  }, Effect.orDie)

  const sandbox: Sandbox = {
    dir,
    bin,
    portless,
    path,
    script,
    read,
    readJson: (name) => read(name).pipe(Effect.flatMap(decodeJson), Effect.orDie),
    fixtureWav,
    write: (name, content) => fs.writeFileString(path(name), content).pipe(Effect.orDie),
    stt,
    sttOk,
    startServer,
    stopServer,
    serverUrl: () => serverUrl,
    dictationState,
    dictate,
    dictationDone,
  }
  return sandbox
})

// What stt posts to OpenRouter.
export const TranscriptionBody = Schema.Struct({
  model: Schema.String,
  input_audio: Schema.Struct({ data: Schema.String, format: Schema.String }),
})
export type TranscriptionBody = typeof TranscriptionBody.Type

export interface Request {
  readonly path: string
  readonly headers: Headers
  readonly body: TranscriptionBody
}

const decodeBody = Schema.decodeUnknownSync(TranscriptionBody)

// A fake OpenRouter that answers every request with `status` and `reply`, recording what it was sent, until the scope closes.
export const fakeOpenRouter = (status: number, reply: object) => {
  const requests: Request[] = []
  return Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        port: 0,
        fetch: (incoming) =>
          incoming.json().then((body) => {
            requests.push({ path: new URL(incoming.url).pathname, headers: incoming.headers, body: decodeBody(body) })
            return Response.json(reply, { status })
          }),
      })
    ),
    (server) => Effect.promise(() => server.stop(true))
  ).pipe(Effect.map((server) => ({ url: server.url.origin, requests })))
}
