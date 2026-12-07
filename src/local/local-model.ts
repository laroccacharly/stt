import { join } from "node:path"
import { Duration, Effect, FileSystem, Option, Schedule, Schema, Semaphore } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { cacheDirectory, runtimeDirectory } from "../paths.ts"
import { exchange, isListening, NotListening } from "../phonon/socket.ts"

const PYTHON_DIRECTORY = join(import.meta.dir, "..", "..", "python")
// The very first start installs the dependencies and downloads the model.
const START_TIMEOUT = Duration.minutes(10)
const LOGS_HINT = "see `journalctl --user -u stt-server`"

// The model's process and the server that started it: a model left by a server that is gone can be adopted.
const ModelPid = Schema.fromJsonString(Schema.Struct({ model: Schema.Finite, server: Schema.Finite }))
const Reply = Schema.fromJsonString(Schema.Struct({ text: Schema.optional(Schema.String), error: Schema.optional(Schema.String) }))

export interface LocalModelSpec {
  readonly id: string
  readonly label: string
  readonly script: string
  readonly extraScripts?: ReadonlyArray<string>
  readonly span: string
}

export interface LocalModelApi<E> {
  // Downloads the model and its dependencies, showing progress.
  readonly prepare: Effect.Effect<void, E>
  // Runs the model server in the foreground.
  readonly serve: Effect.Effect<void, E>
  // Starts the model process unless it is already serving, so it loads while you speak.
  readonly ensureRunning: Effect.Effect<void, E>
  // Stops the model process, freeing its memory.
  readonly stop: Effect.Effect<void, E>
  // PCM at SAMPLE_RATE to text, waiting for the server to come up if it is still loading.
  readonly transcribe: (pcm: Uint8Array) => Effect.Effect<string, E>
}

export const localSocketPath = (id: string): string => join(runtimeDirectory(), `${id}.sock`)

const alive = (id: number) => {
  try {
    process.kill(id, 0)
    return true
  } catch {
    return false
  }
}

// SIGTERM to the model's process group, or to the process alone if it left the group.
const terminate = (id: number) => {
  try {
    process.kill(-id, "SIGTERM")
    return
  } catch {
    process.kill(id, "SIGTERM")
  }
}

// The transcript in the server's JSON reply, or its error.
export const parseLocalReply = <E>(reply: string, spec: Pick<LocalModelSpec, "id" | "label">, fail: (message: string) => E): Effect.Effect<string, E> =>
  Schema.decodeEffect(Reply)(reply.trim()).pipe(
    Effect.mapError(() => fail(`The ${spec.id} server sent an unexpected reply: ${JSON.stringify(reply)}`)),
    Effect.flatMap((parsed) => {
      if (parsed.error !== undefined) {
        return Effect.fail(fail(`${spec.label}: ${parsed.error}`))
      }
      if (parsed.text === undefined) {
        return Effect.fail(fail(`The ${spec.id} server sent no transcript`))
      }
      return Effect.succeed(parsed.text.trim())
    })
  )

// A local Python model run through uv and reached over a Unix socket.
export const makeLocalModel = <E>(spec: LocalModelSpec, fail: (message: string) => E) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const lock = yield* Semaphore.make(1)
    const socket = () => localSocketPath(spec.id)
    const pidPath = join(runtimeDirectory(), `${spec.id}.pid`)
    const scripts = ["serve.py", ...(spec.extraScripts ?? []), spec.script]
    // The model's process group, whether this server started it or adopted it from an earlier one.
    let pid: number | null = null

    // Records who owns the model, so a command that merely exits leaves it alone.
    const claim = (model: number) => fs.writeFileString(pidPath, JSON.stringify({ model, server: process.pid }))

    // The model's pid when this process started it, or when the server that did is gone; another live
    // server's model is left alone, so a dictation exiting cannot stop the service's model.
    const recordedPid = Effect.gen(function* () {
      const text = yield* fs.readFileString(pidPath).pipe(Effect.orElseSucceed(() => ""))
      const recorded = Schema.decodeOption(ModelPid)(text)
      if (Option.isNone(recorded)) {
        return null
      }
      const { model, server } = recorded.value
      if (server === process.pid || !alive(server)) {
        return model
      }
      return null
    })

    const stop = Effect.gen(function* () {
      // A model an earlier server started is only known from its pid file.
      const running = pid ?? (yield* recordedPid)
      pid = null
      if (running === null) {
        return
      }
      if (alive(running)) {
        // uv runs the python model in the group it leads, so one signal stops both.
        terminate(running)
        for (let attempt = 0; attempt < 50 && alive(running); attempt++) {
          yield* Effect.sleep("100 millis")
        }
      }
      yield* fs.remove(pidPath).pipe(Effect.ignore)
    })
    yield* Effect.addFinalizer(() => stop)

    // Copies the scripts to the cache directory, rewriting only what changed so uv keeps their environment.
    const writeScripts = Effect.gen(function* () {
      yield* fs.makeDirectory(cacheDirectory(), { recursive: true })
      for (const name of scripts) {
        const source = yield* fs.readFileString(join(PYTHON_DIRECTORY, name))
        const target = join(cacheDirectory(), name)
        const current = yield* fs.readFileString(target).pipe(Effect.orElseSucceed(() => ""))
        if (current !== source) {
          yield* fs.writeFileString(target, source)
        }
      }
      return join(cacheDirectory(), spec.script)
    }).pipe(Effect.mapError((cause) => fail(`could not write the ${spec.id} scripts: ${cause.message}`)))

    const runUv = Effect.fnUntraced(function* (args: ReadonlyArray<string>) {
      const script = yield* writeScripts
      const command = ChildProcess.make("uv", ["run", "--quiet", "--script", script, ...args], { stdin: "ignore", stdout: "inherit", stderr: "inherit" })
      const code = yield* spawner.exitCode(command).pipe(Effect.mapError((cause) => fail(`could not start uv; is it installed? (${cause.message})`)))
      if (code !== 0) {
        return yield* Effect.fail(fail(`uv ${args.join(" ")} exited with ${code}`))
      }
    })

    // Adopts a model an earlier server left behind, so this one can still stop it.
    const adopt = Effect.gen(function* () {
      if (pid !== null) {
        return
      }
      const recorded = yield* recordedPid
      if (recorded === null) {
        return
      }
      pid = recorded
      yield* claim(recorded).pipe(Effect.ignore)
    })

    const ensureRunning = Effect.gen(function* () {
      if (yield* isListening(socket())) {
        yield* adopt
        return
      }
      if (pid !== null && alive(pid)) return
      pid = null
      yield* fs.makeDirectory(runtimeDirectory(), { recursive: true }).pipe(Effect.mapError((cause) => fail(cause.message)))
      const script = yield* writeScripts
      const spawned = yield* Effect.try({
        try: () => Bun.spawn(["uv", "run", "--quiet", "--script", script, socket()], { detached: true, stdin: "ignore", stdout: "inherit", stderr: "inherit" }),
        catch: (cause) => fail(`could not start uv: ${String(cause)}`),
      })
      pid = spawned.pid
      yield* claim(spawned.pid).pipe(Effect.mapError((cause) => fail(`could not record the model's pid: ${cause.message}`)))
    }).pipe((effect) => lock.withPermit(effect))

    const explainNotListening = Effect.fnUntraced(function* (error: NotListening) {
      if (pid !== null && alive(pid)) {
        return yield* error
      }
      return yield* Effect.fail(fail(`The ${spec.id} process stopped; ${LOGS_HINT}`))
    })

    const transcribe: (pcm: Uint8Array) => Effect.Effect<string, E> = Effect.fn(spec.span)(function* (pcm: Uint8Array) {
      // The server takes an empty request for a readiness probe.
      if (pcm.length === 0) {
        return ""
      }
      const reply = yield* exchange(socket(), pcm).pipe(
        Effect.catchTags({
          SocketError: (error) => Effect.fail(fail(`The ${spec.id} server hung up: ${error.message}; ${LOGS_HINT}`)),
          NotListening: explainNotListening,
        }),
        Effect.retry({ schedule: Schedule.spaced("100 millis"), while: (error) => error instanceof NotListening }),
        Effect.timeoutOrElse({
          duration: START_TIMEOUT,
          orElse: () => Effect.fail(fail(`The ${spec.id} server did not start in time; ${LOGS_HINT}`)),
        }),
        Effect.catchIf(
          (error): error is NotListening => error instanceof NotListening,
          (error) => Effect.fail(fail(error.message))
        )
      )
      return yield* parseLocalReply(reply, spec, fail)
    })

    const api: LocalModelApi<E> = {
      prepare: runUv(["--prepare"]),
      serve: fs.makeDirectory(runtimeDirectory(), { recursive: true }).pipe(
        Effect.mapError((cause) => fail(cause.message)),
        Effect.andThen(runUv([socket()]))
      ),
      ensureRunning,
      stop: stop.pipe((effect) => lock.withPermit(effect)),
      transcribe,
    }
    return api
  })
