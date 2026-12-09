import { Duration } from "effect"

// How often nvidia-smi is asked for the GPU's memory.
export const POLL_INTERVAL = Duration.seconds(10)

// nvidia-smi answers in well under a second; a hung driver must not stall the poll.
export const READ_TIMEOUT = Duration.seconds(5)

// The GPU model gives way to the CPU model once this share of VRAM is used.
export const FALLBACK_RATIO = 0.9

// The GPU model comes back only when it would leave VRAM below this share, counting the memory it held.
export const RECOVER_RATIO = 0.75

// The least time on the CPU model before the GPU model is loaded again, so a game's swings in VRAM cannot make it flap.
export const MIN_CPU_TIME = Duration.seconds(30)
