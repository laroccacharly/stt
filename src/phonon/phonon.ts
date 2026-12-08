import { Context, Effect, Layer, Schema } from "effect"
import { makeLocalModel, parseLocalReply, type LocalModelApi } from "../local/local-model.ts"
import { localSocketPath } from "../paths.ts"

export class PhononError extends Schema.TaggedError<PhononError, { readonly brand: unique symbol }>()("PhononError", {
  message: Schema.String,
}) {}

const SPEC = {
  id: "phonon",
  label: "Phonon",
  script: "phonon.py",
  span: "Phonon.transcribe",
} as const

export const socketPath = (): string => localSocketPath(SPEC.id)

export const parseReply = (reply: string): Effect.Effect<string, PhononError> => parseLocalReply(reply, SPEC, (message) => new PhononError({ message }))

// Phonon-2.5 English on this machine's CPU: a Python server run through uv, reached over a Unix socket.
export class Phonon extends Context.Service<Phonon, LocalModelApi<PhononError>>()("stt/phonon/phonon") {
  static readonly layer = Layer.effect(Phonon, makeLocalModel(SPEC, (message) => new PhononError({ message })).pipe(Effect.map(Phonon.of)))
}
