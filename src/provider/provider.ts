import { Schema } from "effect"

export const ProviderName = Schema.Literals([
  "phonon-2.5-en",
  "fluid-speech-pro",
  "cohere-transcribe-2.0",
  "cohere-transcribe-2.0-nano",
  "qwen3-asr-1.7b",
  "openrouter",
])
export type ProviderName = typeof ProviderName.Type

export interface ProviderInfo {
  readonly label: string
  // The model that transcribes, as the provider names it; saved in the history.
  readonly model: string
  // What the model holds in VRAM, about; set only for GPU models, which give way to the CPU model under GPU memory pressure.
  readonly vramMiB?: number
}

export const PROVIDERS: Readonly<Record<ProviderName, ProviderInfo>> = {
  "phonon-2.5-en": { label: "Phonon-2.5 English (local)", model: "FermionResearch/Phonon-2.5-English" },
  "fluid-speech-pro": { label: "Fluid Speech Pro (local CPU)", model: "FluidVoice-Labs/fluid-speech-pro-onnx" },
  "cohere-transcribe-2.0": { label: "Cohere Transcribe 2.0 (local GPU)", model: "CohereLabs/cohere-transcribe-2.0", vramMiB: 2600 },
  "cohere-transcribe-2.0-nano": { label: "Cohere Transcribe 2.0 Nano (local GPU)", model: "CohereLabs/cohere-transcribe-2.0-nano", vramMiB: 800 },
  "qwen3-asr-1.7b": { label: "Qwen3-ASR 1.7B (local GPU)", model: "Qwen/Qwen3-ASR-1.7B", vramMiB: 2700 },
  openrouter: { label: "OpenRouter (MAI-Transcribe 2)", model: "microsoft/mai-transcribe-2" },
}

export const DEFAULT_PROVIDER: ProviderName = "phonon-2.5-en"

// The local CPU model that stands in for a GPU model while the GPU is short of memory.
export const CPU_FALLBACK: ProviderName = "phonon-2.5-en"
