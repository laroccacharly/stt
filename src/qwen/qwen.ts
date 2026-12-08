import { Context, Effect, Layer, Schema } from "effect"
import { makeLocalModel, parseLocalReply, type LocalModelApi } from "../local/local-model.ts"
import { localSocketPath } from "../paths.ts"

export class QwenError extends Schema.TaggedError<QwenError, { readonly brand: unique symbol }>()("QwenError", {
  message: Schema.String,
}) {}

const SPEC = {
  id: "qwen",
  label: "Qwen",
  script: "qwen.py",
  span: "Qwen.transcribe",
} as const

export const socketPath = (): string => localSocketPath(SPEC.id)

export const parseReply = (reply: string): Effect.Effect<string, QwenError> => parseLocalReply(reply, SPEC, (message) => new QwenError({ message }))

// Qwen3-ASR on an NVIDIA GPU, served through a Unix socket.
export class Qwen extends Context.Service<Qwen, LocalModelApi<QwenError>>()("stt/qwen/qwen") {
  static readonly layer = Layer.effect(Qwen, makeLocalModel(SPEC, (message) => new QwenError({ message })).pipe(Effect.map(Qwen.of)))
}
