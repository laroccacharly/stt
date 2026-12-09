import { expect, test } from "bun:test"
import { Context, Deferred, Effect, Layer, Option, Schedule, Schema, type Scope } from "effect"
import { TestClock } from "effect/testing"
import { Notifier } from "../src/desktop/notifier.ts"
import { POLL_INTERVAL } from "../src/gpu/constants.ts"
import { NvidiaSmiMissingError } from "../src/gpu/errors.ts"
import { GpuFallback } from "../src/gpu/fallback.ts"
import { decidePressure, type FallbackState, INITIAL_FALLBACK } from "../src/gpu/pressure.ts"
import { GpuReader, parseNvidiaSmi } from "../src/gpu/reader.ts"
import { ModelControl } from "../src/provider/models.ts"
import { PROVIDERS, type ProviderName } from "../src/provider/provider.ts"
import { TranscriptionLock } from "../src/provider/transcription-lock.ts"
import { request, runTest, type TestServices } from "./harness.ts"
import { makeSandbox } from "./sandbox.ts"

const TOTAL = 8192

// A GPU whose usage the test sets, and models whose loads it records: loading a model adds its VRAM, and loading the
// CPU model frees the GPU model's.
const makeFakeGpu = () => {
  const gpu = {
    usedMiB: 3000,
    readable: true,
    provider: "cohere-transcribe-2.0" as ProviderName,
    loads: [] as Array<ProviderName>,
    notified: [] as Array<string>,
  }
  const reader = Layer.succeed(GpuReader, {
    read: Effect.gen(function* () {
      if (!gpu.readable) {
        return yield* new NvidiaSmiMissingError({ message: "nvidia-smi: not found" })
      }
      return { usedMiB: gpu.usedMiB, totalMiB: TOTAL }
    }),
  })
  const models = Layer.succeed(ModelControl, {
    chosen: Effect.sync(() => gpu.provider),
    load: (provider) =>
      Effect.sync(() => {
        gpu.loads.push(provider)
        gpu.usedMiB += PROVIDERS[provider].vramMiB ?? -(PROVIDERS[gpu.provider].vramMiB ?? 0)
      }),
  })
  const notifier = Layer.succeed(Notifier, {
    notify: (summary) =>
      Effect.sync(() => {
        gpu.notified.push(summary)
      }),
  })
  const layer = GpuFallback.layer.pipe(Layer.provide(reader), Layer.provide(models), Layer.provide(notifier), Layer.provideMerge(TranscriptionLock.layer))
  return { gpu, layer }
}

// Real time for the fallback's fiber to act on a reading, while the test clock stands still.
const settle = TestClock.withLive(Effect.sleep("30 millis"))

const startFallback = Effect.fn("gpu.test.startFallback")(function* () {
  const { gpu, layer } = makeFakeGpu()
  const context = yield* Layer.build(layer)
  const fallback = Context.get(context, GpuFallback)
  const lock = Context.get(context, TranscriptionLock)
  yield* settle
  // Sets the GPU's usage and lets the next poll come.
  const poll = (usedMiB: number) =>
    Effect.sync(() => {
      gpu.usedMiB = usedMiB
    }).pipe(Effect.andThen(TestClock.adjust(POLL_INTERVAL)), Effect.andThen(settle))
  const expectActive = (provider: ProviderName) =>
    fallback.status.pipe(
      Effect.tap((status) => Effect.sync(() => expect(status.active).toBe(provider))),
      Effect.orDie
    )
  return { gpu, poll, expectActive, lock }
})

const runWithTestClock = <A, E>(body: Effect.Effect<A, E, TestServices | Scope.Scope>) => runTest(body.pipe(Effect.provide(TestClock.layer())))

test("the GPU model gives way to the CPU model at 90% and comes back once it fits again", () =>
  runWithTestClock(
    Effect.gen(function* () {
      const { gpu, poll, expectActive } = yield* startFallback()
      yield* poll(3000)
      expect(gpu.loads).toEqual([])

      yield* poll(7400)
      yield* expectActive("phonon-2.5-en")
      expect(gpu.loads).toEqual(["phonon-2.5-en"])

      // 4600 MiB looks roomy, but with the model's 2600 MiB back it would be at 88% again.
      yield* TestClock.adjust("31 seconds")
      yield* poll(4600)
      yield* expectActive("phonon-2.5-en")

      yield* poll(3200)
      yield* expectActive("cohere-transcribe-2.0")
      expect(gpu.loads).toEqual(["phonon-2.5-en", "cohere-transcribe-2.0"])
      expect(gpu.notified).toEqual(["GPU memory is short (90% used)", "GPU memory freed up (39% used)"])
    })
  ))

test("the GPU model stays away for a while after giving way, so it cannot flap", () =>
  runWithTestClock(
    Effect.gen(function* () {
      const { gpu, poll, expectActive } = yield* startFallback()
      yield* poll(7800)
      yield* expectActive("phonon-2.5-en")

      yield* poll(1000)
      yield* expectActive("phonon-2.5-en")

      yield* TestClock.adjust("30 seconds")
      yield* poll(1000)
      yield* expectActive("cohere-transcribe-2.0")
      expect(gpu.loads).toEqual(["phonon-2.5-en", "cohere-transcribe-2.0"])
    })
  ))

test("a switch waits for the transcription in progress", () =>
  runWithTestClock(
    Effect.gen(function* () {
      const { gpu, poll, expectActive, lock } = yield* startFallback()
      const done = yield* Deferred.make<boolean>()
      const started = yield* Deferred.make<boolean>()
      yield* lock.withPermit(Deferred.succeed(started, true).pipe(Effect.andThen(Deferred.await(done)))).pipe(Effect.forkScoped)
      yield* Deferred.await(started)

      yield* poll(7800)
      expect(gpu.loads).toEqual([])

      yield* Deferred.succeed(done, true)
      yield* settle
      yield* expectActive("phonon-2.5-en")
      expect(gpu.loads).toEqual(["phonon-2.5-en"])
    })
  ))

test("an unreadable GPU or a provider off the GPU never switches models", () =>
  runWithTestClock(
    Effect.gen(function* () {
      const { gpu, poll, expectActive } = yield* startFallback()
      gpu.readable = false
      yield* poll(8000)
      gpu.readable = true
      gpu.provider = "openrouter"
      yield* poll(8000)
      yield* expectActive("openrouter")
      expect(gpu.loads).toEqual([])
      expect(gpu.notified).toEqual([])
    })
  ))

test("decidePressure releases a fallback once the chosen provider leaves the GPU", () => {
  const onCpu: FallbackState = { ...INITIAL_FALLBACK, onCpu: true }
  const usage = Option.some({ usedMiB: 8000, totalMiB: TOTAL })
  expect(decidePressure({ vramMiB: Option.none(), usage, state: onCpu, nowMs: 0 })._tag).toBe("Release")
  expect(decidePressure({ vramMiB: Option.none(), usage, state: INITIAL_FALLBACK, nowMs: 0 })._tag).toBe("Stay")
  expect(decidePressure({ vramMiB: Option.some(2600), usage: Option.none(), state: INITIAL_FALLBACK, nowMs: 0 })._tag).toBe("Stay")
})

test("parseNvidiaSmi reads the first GPU's used and total MiB", () =>
  runTest(
    Effect.gen(function* () {
      const usage = yield* parseNvidiaSmi("7512, 8192\n1024, 24576\n")
      expect(usage).toEqual({ usedMiB: 7512, totalMiB: 8192 })
      const invalid = yield* parseNvidiaSmi("[N/A], 8192\n").pipe(Effect.flip)
      expect(invalid._tag).toBe("GpuUsageParseError")
      const empty = yield* parseNvidiaSmi("").pipe(Effect.flip)
      expect(empty._tag).toBe("GpuUsageParseError")
    })
  ))

const Settings = Schema.Struct({
  provider: Schema.String,
  active: Schema.Struct({ name: Schema.String }),
  fallback: Schema.NullOr(Schema.String),
  gpu: Schema.NullOr(Schema.Struct({ usedMiB: Schema.Finite, totalMiB: Schema.Finite })),
})

test.concurrent("the server moves a GPU provider to the CPU model when nvidia-smi reports VRAM nearly full, and says so in its settings", () =>
  runTest(
    Effect.gen(function* () {
      const sandbox = yield* makeSandbox()
      yield* sandbox.sttOk("provider", "set", "cohere-transcribe-2.0")
      yield* sandbox.write("gpu", "7600, 8192\n")
      const url = yield* sandbox.startServer

      const settings = request(`${url}/v1/settings`).pipe(
        Effect.flatMap((reply) => Schema.decodeUnknownEffect(Settings)(reply.body)),
        Effect.orDie
      )
      const moved = yield* settings.pipe(
        Effect.repeat({ until: (snapshot) => snapshot.active.name === "phonon-2.5-en", schedule: Schedule.spaced("25 millis") }),
        Effect.timeout("4 seconds"),
        Effect.orDie
      )
      expect(moved.provider).toBe("cohere-transcribe-2.0")
      expect(moved.gpu).toEqual({ usedMiB: 7600, totalMiB: 8192 })
      expect(moved.fallback).toContain("GPU memory is short (93% used)")
      const uv = yield* sandbox.read("uv")
      expect(uv).toContain("phonon.py")
    })
  ))
