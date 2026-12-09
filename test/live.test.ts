import { expect, test } from "bun:test"
import { Array as Arr, Config, Effect, FileSystem, Path, pipe, Record as Rec, Schedule, String as Str } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { runTest } from "./harness.ts"
import { makeSandbox, type Sandbox } from "./sandbox.ts"

// Real models and the real OpenRouter API: run with `bun run test:live`.
const isLive = Effect.runSync(Config.String("LIVE").pipe(Config.withDefault(""))) === "1"
const live = test.skipIf(!isLive)

const SPEECH = {
  "hello.pcm": "the quick brown fox jumps over the lazy dog",
  "quilter.pcm": "mister quilter is the apostle of the middle classes and we are glad to welcome his gospel",
}

const words = (text: string) =>
  pipe(
    text,
    Str.toLowerCase,
    Str.replaceAll(/\bmr\.?\b/gu, "mister"),
    Str.replaceAll(/[^a-z ]/gu, ""),
    Str.split(/\s+/u),
    Arr.filter(Str.isNonEmpty),
    Arr.join(" ")
  )

// The real uv, home and stt cache, so the model's environment and download are reused.
const realModelSandbox = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* Config.String("HOME")
  const sandbox = yield* makeSandbox({ HOME: home })
  const cache = path.join(home, ".stt", "cache")
  yield* fs.makeDirectory(cache, { recursive: true })
  yield* fs.symlink(cache, sandbox.path("stt", "cache"))
  yield* fs.remove(path.join(sandbox.bin, "uv"))
  return sandbox
})

// Every fixture transcribed through the running server matches what was said.
const transcribesSpeech = Effect.fn("live.transcribesSpeech")(function* (sandbox: Sandbox) {
  for (const [fixture, expected] of Rec.toEntries(SPEECH)) {
    const file = yield* sandbox.fixtureWav(fixture)
    const transcribed = yield* sandbox.sttOk("transcribe", file)
    expect(words(transcribed.stdout)).toBe(expected)
  }
})

// The processes serving the model on `socket`.
const modelProcesses = Effect.fn("live.modelProcesses")(function* (socket: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const lines = yield* spawner.lines(ChildProcess.make("ps", ["-eo", "pid=,args="], { stdin: "ignore" }))
  return Arr.filter(lines, (line) => Str.includes(socket)(line))
})

live(
  "phonon transcribes real speech",
  () =>
    runTest(
      Effect.gen(function* () {
        const sandbox = yield* realModelSandbox
        yield* sandbox.startServer
        yield* transcribesSpeech(sandbox)
        const socket = sandbox.path("stt", "run", "phonon.sock")
        const running = yield* modelProcesses(socket)
        expect(running.length).toBeGreaterThan(0)

        yield* sandbox.stopServer

        const left = yield* modelProcesses(socket).pipe(Effect.repeat({ schedule: Schedule.spaced("50 millis"), times: 100, until: Arr.isArrayEmpty }))
        expect(left).toEqual([])
      })
    ),
  360_000
)

for (const provider of ["qwen3-asr-1.7b", "fluid-speech-pro", "cohere-transcribe-2.0", "cohere-transcribe-2.0-nano"] as const) {
  live(
    `${provider} transcribes real speech`,
    () =>
      runTest(
        Effect.gen(function* () {
          const sandbox = yield* realModelSandbox
          yield* sandbox.sttOk("provider", "set", provider)
          yield* sandbox.startServer
          yield* transcribesSpeech(sandbox)
        })
      ),
    360_000
  )
}

live(
  "OpenRouter transcribes real speech with the key from the keyring",
  () =>
    runTest(
      Effect.gen(function* () {
        const sandbox = yield* makeSandbox({ OPENROUTER_API_KEY: "" })
        yield* sandbox.sttOk("provider", "set", "openrouter")
        yield* sandbox.startServer
        const file = yield* sandbox.fixtureWav("hello.pcm")

        const transcribed = yield* sandbox.stt("transcribe", file)

        expect(transcribed.stderr).toBe("")
        expect(words(transcribed.stdout)).toBe(SPEECH["hello.pcm"])
      })
    ),
  60_000
)
