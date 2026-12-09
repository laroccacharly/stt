import { Duration, Option, Schema } from "effect"
import { FALLBACK_RATIO, MIN_CPU_TIME, RECOVER_RATIO } from "./constants.ts"

// The GPU's memory as nvidia-smi reports it, in MiB; also served in the settings snapshot.
export const GpuUsage = Schema.Struct({
  usedMiB: Schema.Finite,
  totalMiB: Schema.Finite,
})
export type GpuUsage = typeof GpuUsage.Type

export const usageRatio = (usage: GpuUsage): number => {
  if (usage.totalMiB <= 0) {
    return 0
  }
  return usage.usedMiB / usage.totalMiB
}

export const usagePercent = (usage: GpuUsage): number => Math.round(usageRatio(usage) * 100)

// Whether the GPU model gave way to the CPU model, since when, and the usage that made it.
export interface FallbackState {
  readonly onCpu: boolean
  readonly sinceMs: number
  readonly trigger: Option.Option<GpuUsage>
}

export const INITIAL_FALLBACK: FallbackState = { onCpu: false, sinceMs: 0, trigger: Option.none() }

export interface PressureInput {
  // What the chosen provider holds in VRAM; none when it runs off the GPU, so it has nothing to give back.
  readonly vramMiB: Option.Option<number>
  // None while nvidia-smi cannot be read.
  readonly usage: Option.Option<GpuUsage>
  readonly state: FallbackState
  readonly nowMs: number
}

// What the fallback does next: nothing, move to the CPU model, bring the GPU model back, or forget a fallback that no
// longer applies because the chosen provider changed to one off the GPU.
export type PressureDecision =
  | { readonly _tag: "Stay" }
  | { readonly _tag: "Release" }
  | { readonly _tag: "UseCpu"; readonly usage: GpuUsage }
  | { readonly _tag: "UseGpu"; readonly usage: GpuUsage }

const STAY: PressureDecision = { _tag: "Stay" }

// The GPU model fits again once it would leave VRAM under the recover share, after a minimum time on the CPU model.
const recovered = (usage: GpuUsage, vramMiB: number, state: FallbackState, nowMs: number): boolean => {
  if (nowMs - state.sinceMs < Duration.toMillis(MIN_CPU_TIME)) {
    return false
  }
  return usageRatio({ usedMiB: usage.usedMiB + vramMiB, totalMiB: usage.totalMiB }) < RECOVER_RATIO
}

export const decidePressure = (input: PressureInput): PressureDecision => {
  if (Option.isNone(input.vramMiB)) {
    if (input.state.onCpu) {
      return { _tag: "Release" }
    }
    return STAY
  }
  if (Option.isNone(input.usage)) {
    return STAY
  }
  const usage = input.usage.value
  if (!input.state.onCpu && usageRatio(usage) >= FALLBACK_RATIO) {
    return { _tag: "UseCpu", usage }
  }
  if (input.state.onCpu && recovered(usage, input.vramMiB.value, input.state, input.nowMs)) {
    return { _tag: "UseGpu", usage }
  }
  return STAY
}
