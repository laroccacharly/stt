import { Effect } from "effect"
import type { CredentialsError } from "effect-lib/credentials"
import { Cohere, CohereNano, type CohereError, type CohereNanoError } from "../cohere/cohere.ts"
import { FluidSpeech, type FluidSpeechError } from "../fluid/fluid.ts"
import { OpenRouter, type OpenRouterError } from "../openrouter/openrouter.ts"
import { Phonon, type PhononError } from "../phonon/phonon.ts"
import { Qwen, type QwenError } from "../qwen/qwen.ts"
import type { ProviderName } from "./provider.ts"

export type LocalTranscribeError = PhononError | FluidSpeechError | CohereError | CohereNanoError | QwenError
export type TranscribeError = LocalTranscribeError | OpenRouterError | CredentialsError

export type LocalProviderServices = Phonon | FluidSpeech | Cohere | CohereNano | Qwen
export type TranscribeServices = LocalProviderServices | OpenRouter

export interface Transcriber {
  // Run before recording: checks the API key, or starts the local model so it loads while you speak.
  readonly prepare: Effect.Effect<void, TranscribeError>
  // PCM at SAMPLE_RATE to text.
  readonly transcribe: (pcm: Uint8Array) => Effect.Effect<string, TranscribeError>
}

export const transcriberFor = (provider: ProviderName): Effect.Effect<Transcriber, never, TranscribeServices> =>
  Effect.gen(function* () {
    switch (provider) {
      case "openrouter": {
        const openRouter = yield* OpenRouter
        return { prepare: openRouter.checkKey, transcribe: openRouter.transcribe }
      }
      case "fluid-speech-pro": {
        const fluid = yield* FluidSpeech
        return { prepare: fluid.ensureRunning, transcribe: fluid.transcribe }
      }
      case "cohere-transcribe-2.0": {
        const cohere = yield* Cohere
        return { prepare: cohere.ensureRunning, transcribe: cohere.transcribe }
      }
      case "cohere-transcribe-2.0-nano": {
        const cohereNano = yield* CohereNano
        return { prepare: cohereNano.ensureRunning, transcribe: cohereNano.transcribe }
      }
      case "qwen3-asr-1.7b": {
        const qwen = yield* Qwen
        return { prepare: qwen.ensureRunning, transcribe: qwen.transcribe }
      }
      case "phonon-2.5-en": {
        const phonon = yield* Phonon
        return { prepare: phonon.ensureRunning, transcribe: phonon.transcribe }
      }
    }
  })

// Downloads a local provider's model and dependencies upfront, when selected by `stt provider set`.
export const prepareLocalProvider = (provider: ProviderName): Effect.Effect<void, LocalTranscribeError, LocalProviderServices> =>
  Effect.gen(function* () {
    switch (provider) {
      case "phonon-2.5-en":
        yield* (yield* Phonon).prepare
        return
      case "fluid-speech-pro":
        yield* (yield* FluidSpeech).prepare
        return
      case "cohere-transcribe-2.0":
        yield* (yield* Cohere).prepare
        return
      case "cohere-transcribe-2.0-nano":
        yield* (yield* CohereNano).prepare
        return
      case "qwen3-asr-1.7b":
        yield* (yield* Qwen).prepare
        return
      case "openrouter":
        return
    }
  })

// Stops every local model other than `active`, releasing its CPU RAM or GPU VRAM.
export const stopOtherLocalProviders = (active: ProviderName): Effect.Effect<void, LocalTranscribeError, LocalProviderServices> =>
  Effect.gen(function* () {
    if (active !== "phonon-2.5-en") yield* (yield* Phonon).stop
    if (active !== "fluid-speech-pro") yield* (yield* FluidSpeech).stop
    if (active !== "cohere-transcribe-2.0") yield* (yield* Cohere).stop
    if (active !== "cohere-transcribe-2.0-nano") yield* (yield* CohereNano).stop
    if (active !== "qwen3-asr-1.7b") yield* (yield* Qwen).stop
  })
