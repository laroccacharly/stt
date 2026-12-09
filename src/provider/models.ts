import { Context, Effect, type FileSystem, Layer } from "effect"
import type { JsonStoreError } from "effect-lib/json-store"
import { currentProvider } from "../config/config.ts"
import type { Paths } from "../paths.ts"
import type { ProviderName } from "./provider.ts"
import { stopOtherLocalProviders, transcriberFor, type TranscribeError, type TranscribeServices } from "./transcriber.ts"

// Reads the chosen provider and loads a model; the GPU fallback acts through this, so tests can stand in for the models.
export class ModelControl extends Context.Service<
  ModelControl,
  {
    readonly chosen: Effect.Effect<ProviderName, JsonStoreError>
    // Loads `provider` and unloads every other local model, freeing its RAM or VRAM.
    readonly load: (provider: ProviderName) => Effect.Effect<void, TranscribeError>
  }
>()("stt/provider/models/ModelControl") {
  static readonly layer = Layer.effect(
    ModelControl,
    Effect.gen(function* () {
      const context = yield* Effect.context<TranscribeServices | FileSystem.FileSystem | Paths>()
      const load = Effect.fn("ModelControl.load")(function* (provider: ProviderName) {
        yield* stopOtherLocalProviders(provider)
        const transcriber = yield* transcriberFor(provider)
        yield* transcriber.prepare
      })
      return ModelControl.of({
        chosen: currentProvider.pipe(Effect.provide(context)),
        load: (provider) => load(provider).pipe(Effect.provide(context)),
      })
    })
  )
}
