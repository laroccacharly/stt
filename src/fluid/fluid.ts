import { Context, Effect, Layer, Schema } from "effect"
import { makeLocalModel, type LocalModelApi } from "../local/local-model.ts"

export class FluidSpeechError extends Schema.TaggedError<FluidSpeechError, { readonly brand: unique symbol }>()("FluidSpeechError", {
  message: Schema.String,
}) {}

const SPEC = {
  id: "fluid",
  label: "Fluid Speech Pro",
  script: "fluid.py",
  span: "FluidSpeech.transcribe",
} as const

// Fluid Speech Pro (INT8 clean mode ONNX) on this machine's CPU, served through a Unix socket.
export class FluidSpeech extends Context.Service<FluidSpeech, LocalModelApi<FluidSpeechError>>()("stt/fluid/fluid/FluidSpeech") {
  static readonly layer = Layer.effect(FluidSpeech, makeLocalModel(SPEC, (message) => new FluidSpeechError({ message })).pipe(Effect.map(FluidSpeech.of)))
}
