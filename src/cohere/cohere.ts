import { Context, Effect, Layer, Schema } from "effect"
import { makeLocalModel, type LocalModelApi } from "../local/local-model.ts"
import { localSocketPath } from "../paths.ts"

export class CohereError extends Schema.TaggedError<CohereError, { readonly brand: unique symbol }>()("CohereError", {
  message: Schema.String,
}) {}

export class CohereNanoError extends Schema.TaggedError<CohereNanoError, { readonly brand: unique symbol }>()("CohereNanoError", {
  message: Schema.String,
}) {}

const COHERE_SPEC = {
  id: "cohere",
  label: "Cohere",
  script: "cohere.py",
  extraScripts: ["cohere_v2.py"],
  span: "Cohere.transcribe",
} as const

const COHERE_NANO_SPEC = {
  id: "cohere-nano",
  label: "Cohere Nano",
  script: "cohere_nano.py",
  extraScripts: ["cohere_v2.py"],
  span: "CohereNano.transcribe",
} as const

export const cohereSocketPath = (): string => localSocketPath(COHERE_SPEC.id)
export const cohereNanoSocketPath = (): string => localSocketPath(COHERE_NANO_SPEC.id)

// Cohere Transcribe 2.0 (2B Q8_0 GGUF) on an NVIDIA GPU via CrispASR, served through a Unix socket.
export class Cohere extends Context.Service<Cohere, LocalModelApi<CohereError>>()("stt/cohere/cohere") {
  static readonly layer = Layer.effect(Cohere, makeLocalModel(COHERE_SPEC, (message) => new CohereError({ message })).pipe(Effect.map(Cohere.of)))
}

// Cohere Transcribe 2.0 Nano (450M Q8_0 GGUF) on an NVIDIA GPU via CrispASR, served through a Unix socket.
export class CohereNano extends Context.Service<CohereNano, LocalModelApi<CohereNanoError>>()("stt/cohere/cohere/CohereNano") {
  static readonly layer = Layer.effect(
    CohereNano,
    makeLocalModel(COHERE_NANO_SPEC, (message) => new CohereNanoError({ message })).pipe(Effect.map(CohereNano.of))
  )
}
