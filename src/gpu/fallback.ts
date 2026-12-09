import { Cause, Clock, Context, Effect, Layer, Option, Ref, Schedule } from "effect"
import type { JsonStoreError } from "effect-lib/json-store"
import { Notifier } from "../desktop/notifier.ts"
import { ModelControl } from "../provider/models.ts"
import { CPU_FALLBACK, PROVIDERS, type ProviderName } from "../provider/provider.ts"
import { TranscriptionLock } from "../provider/transcription-lock.ts"
import { POLL_INTERVAL } from "./constants.ts"
import type { GpuReadError } from "./errors.ts"
import { decidePressure, type FallbackState, type GpuUsage, INITIAL_FALLBACK, usagePercent } from "./pressure.ts"
import { GpuReader } from "./reader.ts"

// The provider the user chose, the one transcribing now, why they differ (null when they do not), and the GPU's memory
// at the last read (none while it cannot be read).
export interface FallbackStatus {
  readonly chosen: ProviderName
  readonly active: ProviderName
  readonly notice: string | null
  readonly gpu: Option.Option<GpuUsage>
}

export interface GpuFallbackApi {
  readonly status: Effect.Effect<FallbackStatus, JsonStoreError>
}

const vramOf = (provider: ProviderName): Option.Option<number> => Option.fromUndefinedOr(PROVIDERS[provider].vramMiB)

const standsIn = (state: FallbackState, chosen: ProviderName): boolean => state.onCpu && Option.isSome(vramOf(chosen))

const activeProvider = (state: FallbackState, chosen: ProviderName): ProviderName => {
  if (standsIn(state, chosen)) {
    return CPU_FALLBACK
  }
  return chosen
}

const fallbackNotice = (state: FallbackState, chosen: ProviderName): string | null => {
  if (!standsIn(state, chosen)) {
    return null
  }
  const full = Option.match(state.trigger, { onNone: () => "", onSome: (usage) => ` (${usagePercent(usage)}% used)` })
  return `GPU memory is short${full}: ${PROVIDERS[CPU_FALLBACK].label} stands in for ${PROVIDERS[chosen].label} until it frees up`
}

const describe = (usage: GpuUsage) => `${usage.usedMiB}/${usage.totalMiB} MiB (${usagePercent(usage)}%)`

// Polls the GPU's memory: unloads the GPU model for the CPU model when VRAM runs short, and brings it back once there is
// room for it again. Every switch holds the transcription lock, so none happens in the middle of a transcription.
const makeGpuFallback = Effect.gen(function* () {
  const reader = yield* GpuReader
  const models = yield* ModelControl
  const lock = yield* TranscriptionLock
  const notifier = yield* Notifier
  const state = yield* Ref.make(INITIAL_FALLBACK)
  const gpu = yield* Ref.make(Option.none<GpuUsage>())
  // The last read failure, so a missing nvidia-smi is logged once rather than at every poll.
  let lastFailure: string | null = null

  const unreadable = Effect.fnUntraced(function* (error: GpuReadError) {
    if (error.message !== lastFailure) {
      yield* Effect.logWarning(`GPU memory is unknown: ${error.message}`)
    }
    lastFailure = error.message
    return Option.none<GpuUsage>()
  })

  const read = reader.read.pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        lastFailure = null
      })
    ),
    Effect.asSome,
    Effect.catch(unreadable),
    Effect.tap((usage) => Ref.set(gpu, usage))
  )

  const load = (provider: ProviderName) =>
    models.load(provider).pipe(Effect.catchCause((cause) => Effect.logError(`could not load ${provider}`, Cause.pretty(cause))))

  // Decides under the lock, so the choice and state it reads cannot change before it acts.
  const decideAndAct = Effect.fnUntraced(function* (usage: Option.Option<GpuUsage>) {
    const chosen = yield* models.chosen
    const current = yield* Ref.get(state)
    const nowMs = yield* Clock.currentTimeMillis
    const decision = decidePressure({ vramMiB: vramOf(chosen), usage, state: current, nowMs })
    switch (decision._tag) {
      case "Stay":
        return
      case "Release":
        return yield* Ref.set(state, INITIAL_FALLBACK)
      case "UseCpu":
        yield* Effect.logWarning(`GPU memory at ${describe(decision.usage)}: unloading ${chosen} for ${CPU_FALLBACK}`)
        yield* load(CPU_FALLBACK)
        yield* Ref.set(state, { onCpu: true, sinceMs: nowMs, trigger: Option.some(decision.usage) })
        return yield* notifier.notify(
          `GPU memory is short (${usagePercent(decision.usage)}% used)`,
          `${PROVIDERS[CPU_FALLBACK].label} stands in for ${PROVIDERS[chosen].label}`
        )
      case "UseGpu":
        yield* Effect.logInfo(`GPU memory at ${describe(decision.usage)}: loading ${chosen} again`)
        yield* load(chosen)
        yield* Ref.set(state, INITIAL_FALLBACK)
        return yield* notifier.notify(`GPU memory freed up (${usagePercent(decision.usage)}% used)`, `${PROVIDERS[chosen].label} is back`)
    }
  })

  const poll = read.pipe(
    Effect.flatMap((usage) => lock.withPermit(decideAndAct(usage))),
    Effect.catch((error) => Effect.logError(`GPU fallback: ${error.message}`))
  )
  yield* poll.pipe(Effect.repeat(Schedule.spaced(POLL_INTERVAL)), Effect.forkScoped)

  const status = Effect.gen(function* () {
    const chosen = yield* models.chosen
    const current = yield* Ref.get(state)
    const usage = yield* Ref.get(gpu)
    return { chosen, active: activeProvider(current, chosen), notice: fallbackNotice(current, chosen), gpu: usage }
  })
  const api: GpuFallbackApi = { status }
  return api
})

export class GpuFallback extends Context.Service<GpuFallback, GpuFallbackApi>()("stt/gpu/fallback/GpuFallback") {
  static readonly layer = Layer.effect(GpuFallback, makeGpuFallback)
}
