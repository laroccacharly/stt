import { Context, Effect, Layer, Schema } from "effect"
import { localSocketPath, makeLocalModel, type LocalModelApi } from "../local/local-model.ts"

export class FluidSpeechError extends Schema.TaggedError<FluidSpeechError>()("FluidSpeechError", {
  message: Schema.String,
}) {}

const SPEC = {
  id: "fluid",
  label: "Fluid Speech Pro",
  script: "fluid.py",
  span: "FluidSpeech.transcribe",
} as const

export const socketPath = (): string => localSocketPath(SPEC.id)

// Fluid Speech Pro (INT8 clean mode ONNX) on this machine's CPU, served through a Unix socket.
export class FluidSpeech extends Context.Service<FluidSpeech, LocalModelApi<FluidSpeechError>>()("stt/fluid/FluidSpeech") {
  static readonly layer = Layer.effect(FluidSpeech, makeLocalModel(SPEC, (message) => new FluidSpeechError({ message })).pipe(Effect.map(FluidSpeech.of)))
}
