import { Context, Layer, Semaphore } from "effect"

// One transcription or model switch at a time, so a model is never unloaded under a transcription that uses it.
export class TranscriptionLock extends Context.Service<TranscriptionLock, Semaphore.Semaphore>()("stt/provider/transcription-lock/TranscriptionLock") {
  static readonly layer = Layer.effect(TranscriptionLock, Semaphore.make(1))
}
