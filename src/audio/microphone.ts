import { Context, Effect, Layer, Option, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { SAMPLE_RATE } from "./pcm.ts"

export class MicrophoneError extends Schema.TaggedError<MicrophoneError, { readonly brand: unique symbol }>()("MicrophoneError", {
  message: Schema.String,
}) {}

// PipeWire falls back to the default source when the target is not plugged in.
const targetArgs = (mic: Option.Option<string>) => Option.match(mic, { onNone: () => [], onSome: (node) => ["--target", node] })

const pwRecord = (mic: Option.Option<string>) =>
  ChildProcess.make("pw-record", ["--raw", "--format", "s16", "--channels", "1", "--rate", String(SAMPLE_RATE), ...targetArgs(mic), "-"], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  })

// Capture through PipeWire's pw-record, which runs while the stream is pulled.
export class Microphone extends Context.Service<
  Microphone,
  {
    // PCM chunks at SAMPLE_RATE from the source node named `mic`, or the default source, until interrupted; fails if pw-record exits first.
    readonly chunks: (mic: Option.Option<string>) => Stream.Stream<Uint8Array, MicrophoneError>
  }
>()("stt/audio/microphone") {
  static readonly layer = Layer.effect(
    Microphone,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const failed = (message: string) => new MicrophoneError({ message })
      const chunks = (mic: Option.Option<string>) =>
        Stream.unwrap(
          spawner.spawn(pwRecord(mic)).pipe(
            Effect.mapBoth({
              onFailure: (cause) => failed(`could not start pw-record: ${cause.message}`),
              onSuccess: (handle) =>
                handle.stdout.pipe(
                  Stream.mapError((cause) => failed(`could not read pw-record: ${cause.message}`)),
                  Stream.concat(Stream.fail(failed("Microphone stopped unexpectedly (pw-record exited)")))
                ),
            })
          )
        )
      return Microphone.of({ chunks })
    })
  )
}
