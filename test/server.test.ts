import { expect, test } from "bun:test"
import { Context, Duration, Effect, FileSystem, Layer, Option, Schema, Stream } from "effect"
import * as Portless from "effect-lib/portless"
import { testRegistry } from "effect-lib/portless/testing"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { SttClient } from "../client/index.ts"
import { Apis, serverLayer, type TranscriptionApi } from "../src/server/server.ts"
import { request, runTest } from "./harness.ts"
import { fakeOpenRouter, makeSandbox, type Sandbox } from "./sandbox.ts"

// A server that a SIGKILL left behind: its pid is never a live process.
const GONE = 2_147_483_647

const UNUSED: TranscriptionApi["transcribe"] = () => Effect.succeed({ model: "test-model", provider: "test-provider", text: "unused" })

// The API alone, served and registered in a portless directory of its own until the test ends.
const startApi = Effect.fn("server.test.startApi")(function* (api: TranscriptionApi) {
  const fs = yield* FileSystem.FileSystem
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "stt-portless-" })
  const context = yield* Layer.build(
    serverLayer.pipe(
      Layer.provide([Layer.succeed(Apis, { transcription: api, dictation: Option.none(), settings: Option.none() }), testRegistry(directory).layer])
    )
  )
  return Context.get(context, Portless.LocalServer).url
})

const ModelPid = Schema.fromJsonString(Schema.Struct({ model: Schema.Finite, server: Schema.Finite }))

// Records which server owns a model, the way the server writes it.
const writePidFile = Effect.fn("server.test.writePidFile")(function* (sandbox: Sandbox, name: string, model: number, server: number) {
  const text = yield* Schema.encodeEffect(ModelPid)({ model, server })
  yield* sandbox.write(`runtime/stt/${name}.pid`, text)
})

const readPidFile = (sandbox: Sandbox, name: string) => sandbox.read(`runtime/stt/${name}.pid`).pipe(Effect.flatMap(Schema.decodeEffect(ModelPid)))

// A detached process standing in for a model, as uv runs it; killed when the scope closes.
const fakeModel = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return yield* spawner.spawn(ChildProcess.make("sleep", ["60"], { detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" }))
})

// A process killed by a signal has no exit code, so its exitCode fails: either way it is gone.
const exitsWithin = (handle: ChildProcessSpawner.ChildProcessHandle, duration: Duration.Input) =>
  handle.exitCode.pipe(Effect.exit, Effect.timeoutOption(duration), Effect.map(Option.isSome))

// A socket something listens on, as a loaded model's.
const listeningSocket = (path: string) =>
  Effect.acquireRelease(
    Effect.sync(() => Bun.listen({ unix: path, socket: { data: () => {} } })),
    (listener) => Effect.sync(() => listener.stop(true))
  )

// A tenth of a second of browser audio: Opus in WebM.
const browserAudio = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const encode = ChildProcess.make(
    "ffmpeg",
    ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.1", "-c:a", "libopus", "-f", "webm", "pipe:1"],
    { stdin: "ignore" }
  )
  const chunks = yield* spawner.spawn(encode).pipe(
    Effect.flatMap((handle) => Stream.runCollect(handle.stdout)),
    Effect.scoped
  )
  return Buffer.concat(chunks)
})

const openRouterServer = Effect.fn("server.test.openRouterServer")(function* (reply: object) {
  const upstream = yield* fakeOpenRouter(200, reply)
  const sandbox = yield* makeSandbox({ STT_OPENROUTER_URL: upstream.url })
  yield* sandbox.sttOk("provider", "set", "openrouter")
  return { upstream, sandbox }
})

test("answers a health check and keeps other unknown paths JSON", () =>
  runTest(
    Effect.gen(function* () {
      const url = yield* startApi({ prepare: Effect.void, transcribe: UNUSED })

      const health = yield* request(new URL("/health", url).href)
      expect(health).toEqual({ status: 200, body: { ok: true } })

      const missing = yield* request(new URL("/v1/missing", url).href, { method: "POST" })
      expect(missing).toEqual({ status: 404, body: { message: "Not found" } })
    })
  ))

test("refuses every route to a browser page, so it cannot spend provider credits", () =>
  runTest(
    Effect.gen(function* () {
      let transcribed = 0
      const url = yield* startApi({
        prepare: Effect.void,
        transcribe: (path) => Effect.sync(() => transcribed++).pipe(Effect.andThen(UNUSED(path))),
      })
      const headers = { origin: "https://evil.example" }

      const health = yield* request(new URL("/health", url).href, { headers })
      expect(health.status).toBe(403)
      const upload = yield* request(new URL("/v1/transcribe", url).href, {
        method: "POST",
        headers,
        bytes: { data: new TextEncoder().encode("bytes"), contentType: "audio/wav" },
      })
      expect(upload.status).toBe(403)
      expect(transcribed).toBe(0)
    })
  ))

test("accepts octet-stream and video bodies for the decoder", () =>
  runTest(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const bodies: Array<string> = []
      const transcribe: TranscriptionApi["transcribe"] = (path) =>
        fs.readFileString(path).pipe(
          Effect.tap((body) => Effect.sync(() => bodies.push(body))),
          Effect.andThen(UNUSED(path)),
          Effect.orDie
        )
      const url = yield* startApi({ prepare: Effect.void, transcribe })

      for (const contentType of ["application/octet-stream", "video/mp4"]) {
        const reply = yield* request(new URL("/v1/transcribe", url).href, {
          method: "POST",
          bytes: { data: new TextEncoder().encode("bytes"), contentType },
        })
        expect(reply.status).toBe(200)
      }
      expect(bodies).toEqual(["bytes", "bytes"])
    })
  ))

test("client prepares, then sends browser audio through the server and transcription pipeline", () =>
  runTest(
    Effect.gen(function* () {
      const { upstream, sandbox } = yield* openRouterServer({ text: "browser speech" })
      // Runs the actual CLI in its isolated environment, so its config and credentials are used.
      const url = yield* sandbox.startServer
      const stt = yield* Effect.service(SttClient).pipe(Effect.provide(SttClient.layer(url)))

      yield* stt.prepare
      expect(upstream.requests).toHaveLength(0)

      const audio = yield* browserAudio
      const transcript = yield* stt.transcribeDetailed({ data: Uint8Array.from(audio).buffer, contentType: "audio/webm" })

      expect(transcript).toEqual({ model: "microsoft/mai-transcribe-2", provider: "openrouter", text: "browser speech" })
      expect(upstream.requests).toHaveLength(1)
      expect(upstream.requests[0]?.body.input_audio.format).toBe("wav")
    })
  ))

test("uploads longer than a short recording reach the decoder", () =>
  runTest(
    Effect.gen(function* () {
      const { sandbox } = yield* openRouterServer({ text: "unused" })
      const url = yield* sandbox.startServer

      // 26 MB of noise is not decodable audio, but it must fail in ffmpeg rather than be rejected for its size.
      const reply = yield* request(`${url}/v1/transcribe`, {
        method: "POST",
        bytes: { data: new Uint8Array(26 * 1024 * 1024), contentType: "audio/webm" },
      })

      expect(reply.status).toBe(502)
      expect(reply.body).toMatchObject({ message: expect.any(String) })
    })
  ))

test("a model an earlier server left behind is stopped when OpenRouter is used", () =>
  runTest(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { sandbox } = yield* openRouterServer({ text: "remote" })
      const model = yield* fakeModel
      yield* writePidFile(sandbox, "phonon", model.pid, GONE)
      const url = yield* sandbox.startServer
      const file = yield* sandbox.fixtureWav("hello.pcm")
      const wav = yield* fs.readFile(file)

      const reply = yield* request(`${url}/v1/transcribe`, { method: "POST", bytes: { data: wav, contentType: "audio/wav" } })

      expect(reply.body).toMatchObject({ text: "remote" })
      const stopped = yield* exitsWithin(model, "3 seconds")
      expect(stopped).toBe(true)
    })
  ))

test("a client leaves a model another server owns alone", () =>
  runTest(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { sandbox } = yield* openRouterServer({ text: "remote" })
      const model = yield* fakeModel
      const owner = yield* fakeModel
      yield* writePidFile(sandbox, "phonon", model.pid, owner.pid)
      yield* sandbox.startServer
      const file = yield* sandbox.fixtureWav("hello.pcm")

      // Both the server and this client's own exit run the model's cleanup; neither may touch the owner's model.
      const transcribed = yield* sandbox.stt("transcribe", file)

      expect(transcribed.stdout).toBe("remote\n")
      const pidFileKept = yield* fs.exists(sandbox.path("runtime", "stt", "phonon.pid"))
      expect(pidFileKept).toBe(true)
      const running = yield* model.isRunning
      expect(running).toBe(true)
    })
  ))

test("preparing another provider releases the previous local model", () =>
  runTest(
    Effect.gen(function* () {
      const sandbox = yield* makeSandbox()
      yield* sandbox.sttOk("provider", "set", "qwen3-asr-1.7b")
      const model = yield* fakeModel
      yield* listeningSocket(sandbox.path("runtime", "stt", "qwen.sock"))
      yield* writePidFile(sandbox, "qwen", model.pid, GONE)
      const url = yield* sandbox.startServer

      const qwen = yield* request(`${url}/v1/prepare`, { method: "POST" })
      expect(qwen.status).toBe(200)
      yield* sandbox.write("config/stt/config.json", '{"provider":"phonon-2.5-en"}')
      const phonon = yield* request(`${url}/v1/prepare`, { method: "POST" })
      expect(phonon.status).toBe(200)
      const stopped = yield* exitsWithin(model, "3 seconds")
      expect(stopped).toBe(true)
    })
  ))

test("an adopted model is owned by the adopting server", () =>
  runTest(
    Effect.gen(function* () {
      const sandbox = yield* makeSandbox()
      // A model an earlier server left behind: listening on the socket, owned by a server that is gone.
      const model = yield* fakeModel
      yield* listeningSocket(sandbox.path("runtime", "stt", "phonon.sock"))
      yield* writePidFile(sandbox, "phonon", model.pid, GONE)
      const url = yield* sandbox.startServer

      const prepared = yield* request(`${url}/v1/prepare`, { method: "POST" })
      expect(prepared.status).toBe(200)
      const adopted = yield* readPidFile(sandbox, "phonon")
      expect(adopted.server).not.toBe(GONE)

      // A command that only builds the layer and exits must leave the server's model alone.
      yield* sandbox.sttOk("provider", "ls")
      const running = yield* model.isRunning
      expect(running).toBe(true)
      const owned = yield* readPidFile(sandbox, "phonon")
      expect(owned.server).not.toBe(GONE)
    })
  ))

test("settings HTTP API lists and switches provider and mic, stops old local models, and rejects cross-origin/non-loopback requests", () =>
  runTest(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const sandbox = yield* makeSandbox()
      const url = yield* sandbox.startServer
      const put = (path: string, json: object, headers: Readonly<Record<string, string>> = {}) => request(`${url}${path}`, { method: "PUT", json, headers })
      const config = sandbox.readJson("config/stt/config.json")

      const initial = yield* request(`${url}/v1/settings`)
      expect(initial.status).toBe(200)
      expect(initial.body).toMatchObject({ provider: "phonon-2.5-en", mic: "", switchingTo: null, switchError: null })

      // Switching the mic persists to config.json and can be cleared back to default.
      const setMic = yield* put("/v1/settings/mic", { mic: "alsa_input.usb-AT2040" })
      expect(setMic.status).toBe(200)
      expect(setMic.body).toMatchObject({ mic: "alsa_input.usb-AT2040" })
      const withMic = yield* config
      expect(withMic).toMatchObject({ mic: "alsa_input.usb-AT2040" })

      const clearMic = yield* put("/v1/settings/mic", { mic: "" })
      expect(clearMic.status).toBe(200)
      expect(clearMic.body).toMatchObject({ mic: "" })
      const cleared = yield* config
      expect(cleared).toEqual({})

      // Switching the provider prepares a local model, persists config.json, and stops previously running local models.
      const setQwen = yield* put("/v1/settings/provider", { provider: "qwen3-asr-1.7b" })
      expect(setQwen.status).toBe(200)
      expect(setQwen.body).toMatchObject({ provider: "qwen3-asr-1.7b", switchingTo: null, switchError: null })
      const uv = yield* sandbox.read("uv")
      expect(uv).toContain("qwen.py --prepare")

      // The CLI uses the running server for `stt provider ls` and `stt provider set`.
      const cliSet = yield* sandbox.sttOk("provider", "set", "openrouter")
      expect(cliSet.stdout).toBe("Using OpenRouter (MAI-Transcribe 2)\n")
      const afterCli = yield* request(`${url}/v1/settings`)
      expect(afterCli.body).toMatchObject({ provider: "openrouter" })

      // Invalid provider returns 400.
      const invalid = yield* put("/v1/settings/provider", { provider: "not-a-provider" })
      expect(invalid.status).toBe(400)

      // Cross-origin and non-loopback Host requests are rejected with 403.
      const crossOrigin = yield* put("/v1/settings/mic", { mic: "bad" }, { origin: "https://evil.example" })
      expect(crossOrigin.status).toBe(403)
      const rebind = yield* request(`${url}/v1/settings`, { headers: { host: "evil.example:4318" } })
      expect(rebind.status).toBe(403)

      // The server binds an ephemeral port, registers in the sandbox's portless registry and stt.url, and unregisters on exit.
      const lookup = Effect.service(Portless.Registry).pipe(
        Effect.flatMap((registry) => registry.lookup("stt")),
        Effect.provide(sandbox.portless.layer)
      )
      expect(Number(new URL(url).port)).toBeGreaterThan(0)
      const registered = yield* lookup
      expect(registered).toEqual(Option.some(url))
      yield* sandbox.stopServer
      const unregistered = yield* lookup
      expect(unregistered).toEqual(Option.none())
      const urlFileKept = yield* fs.exists(sandbox.portless.urlPath("stt"))
      expect(urlFileKept).toBe(false)
    })
  ))
