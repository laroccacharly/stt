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

export const transcriberFor = Effect.fn("transcriber.for")(function* (provider: ProviderName): Effect.fn.Return<Transcriber, never, TranscribeServices> {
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
export const prepareLocalProvider = Effect.fn("transcriber.prepareLocal")(function* (
  provider: ProviderName
): Effect.fn.Return<void, LocalTranscribeError, LocalProviderServices> {
  switch (provider) {
    case "phonon-2.5-en": {
      const phonon = yield* Phonon
      yield* phonon.prepare
      return
    }
    case "fluid-speech-pro": {
      const fluid = yield* FluidSpeech
      yield* fluid.prepare
      return
    }
    case "cohere-transcribe-2.0": {
      const cohere = yield* Cohere
      yield* cohere.prepare
      return
    }
    case "cohere-transcribe-2.0-nano": {
      const cohereNano = yield* CohereNano
      yield* cohereNano.prepare
      return
    }
    case "qwen3-asr-1.7b": {
      const qwen = yield* Qwen
      yield* qwen.prepare
      return
    }
    case "openrouter":
      return
  }
})

// Stops every local model other than `active`, releasing its CPU RAM or GPU VRAM.
export const stopOtherLocalProviders = Effect.fn("transcriber.stopOtherLocal")(function* (
  active: ProviderName
): Effect.fn.Return<void, LocalTranscribeError, LocalProviderServices> {
  const phonon = yield* Phonon
  const fluid = yield* FluidSpeech
  const cohere = yield* Cohere
  const cohereNano = yield* CohereNano
  const qwen = yield* Qwen
  if (active !== "phonon-2.5-en") yield* phonon.stop
  if (active !== "fluid-speech-pro") yield* fluid.stop
  if (active !== "cohere-transcribe-2.0") yield* cohere.stop
  if (active !== "cohere-transcribe-2.0-nano") yield* cohereNano.stop
  if (active !== "qwen3-asr-1.7b") yield* qwen.stop
})
