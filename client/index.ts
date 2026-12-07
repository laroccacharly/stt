import { Config, Context, Duration, Effect, FileSystem, Layer, Option, Schema, String as Str } from "effect"

export const SttClientErrorReason = Schema.Literals(["unreachable", "server", "invalid-response", "timeout"])
export type SttClientErrorReason = typeof SttClientErrorReason.Type

export class SttClientError extends Schema.TaggedError<SttClientError, { readonly brand: unique symbol }>()("SttClientError", {
  message: Schema.String,
  reason: SttClientErrorReason,
}) {}

const TranscriptSchema = Schema.Struct({
  model: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  text: Schema.String,
})

/** A transcript, with the provider and model the server used for it when it reports them. */
export type Transcript = typeof TranscriptSchema.Type

const ServerErrorSchema = Schema.Struct({ message: Schema.String })

export interface AudioInput {
  readonly data: ArrayBuffer
  readonly contentType: string
}

const NOT_RUNNING = "stt-server is not running; start it with `stt service install`"

const notRunning = () => new SttClientError({ message: NOT_RUNNING, reason: "unreachable" })

// stt-server binds a port the OS picks and writes its URL to this file while it runs.
const readUrlFile = Effect.fn("SttClient.readUrlFile")(function* (runtimeDir: string): Effect.fn.Return<string, SttClientError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(`${runtimeDir}/stt.url`).pipe(Effect.mapError(notRunning))
  return Str.trim(text)
})

const urlFromEnvironment = Effect.gen(function* () {
  const override = yield* Config.option(Config.NonEmptyString("STT_SERVER_URL"))
  if (Option.isSome(override)) {
    return override.value
  }
  const runtimeDir = yield* Config.NonEmptyString("XDG_RUNTIME_DIR")
  return yield* readUrlFile(runtimeDir)
})

/** The running stt-server's URL: `STT_SERVER_URL` when set, else the one it wrote to `$XDG_RUNTIME_DIR/stt.url`. */
export const discoverServerUrl: Effect.Effect<string, SttClientError, FileSystem.FileSystem> = urlFromEnvironment.pipe(
  Effect.catchTag("ConfigError", () => Effect.fail(notRunning()))
)

export interface SttClientOptions {
  /** How long each call may take; calls wait as long as the server works when it is not set. */
  readonly timeout?: Duration.Input
}

export class SttClient extends Context.Service<
  SttClient,
  {
    /** Asks the server to start the local model or check the key the next transcription needs. */
    readonly prepare: Effect.Effect<void, SttClientError>
    readonly transcribe: (audio: AudioInput) => Effect.Effect<string, SttClientError>
    readonly transcribeDetailed: (audio: AudioInput) => Effect.Effect<Transcript, SttClientError>
  }
>()("stt/client/SttClient") {
  /** A client for the server at `baseUrl`. */
  static layer(baseUrl: string, options: SttClientOptions = {}): Layer.Layer<SttClient> {
    return Layer.succeed(SttClient)(make(Effect.succeed(baseUrl), options))
  }

  /** A client for the stt-server running on this machine, found at each call, so it follows the server across restarts. */
  static layerDiscovered(options: SttClientOptions = {}): Layer.Layer<SttClient, never, FileSystem.FileSystem> {
    return Layer.effect(
      SttClient,
      Effect.gen(function* () {
        // The FileSystem and the config (STT_SERVER_URL, XDG_RUNTIME_DIR) the layer was built with.
        const context = yield* Effect.context<FileSystem.FileSystem>()
        return make(discoverServerUrl.pipe(Effect.provide(context)), options)
      })
    )
  }
}

const make = (serverUrl: Effect.Effect<string, SttClientError>, options: SttClientOptions): SttClient["Service"] => {
  // A long file or a cold model load can take many minutes, so only a caller that asks for a limit gets one.
  const limited = <A>(effect: Effect.Effect<A, SttClientError>): Effect.Effect<A, SttClientError> => {
    if (options.timeout === undefined) {
      return effect
    }
    const timeout = Duration.fromInputUnsafe(options.timeout)
    return effect.pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Effect.fail(
            new SttClientError({
              message: `stt-server did not answer within ${Duration.format(timeout)}`,
              reason: "timeout",
            })
          ),
      })
    )
  }

  const call = Effect.fn("SttClient.call")(function* (path: string, init: RequestInit): Effect.fn.Return<Response, SttClientError> {
    const baseUrl = yield* serverUrl
    return yield* Effect.tryPromise({
      try: (signal) => fetch(new URL(path, baseUrl), { ...init, signal }),
      catch: () =>
        new SttClientError({
          message: `stt-server is not reachable at ${baseUrl}; start it with \`stt service install\``,
          reason: "unreachable",
        }),
    })
  })

  // The body of a response that should carry JSON, or an invalid-response failure when it does not.
  const bodyOf = (response: Response): Effect.Effect<Schema.Json, SttClientError> =>
    Effect.tryPromise({
      try: () => response.json(),
      catch: () =>
        new SttClientError({
          message: `Invalid stt response (HTTP ${response.status})`,
          reason: "invalid-response",
        }),
    })

  // The server explains a failure in `{ message }`; a body it cannot parse leaves only the status.
  const failure = Effect.fn("SttClient.failure")(function* (response: Response): Effect.fn.Return<never, SttClientError> {
    const body = yield* bodyOf(response).pipe(Effect.option)
    if (Option.isSome(body)) {
      const error = Schema.decodeUnknownOption(ServerErrorSchema)(body.value)
      if (Option.isSome(error)) {
        return yield* new SttClientError({ message: error.value.message, reason: "server" })
      }
    }
    return yield* new SttClientError({ message: `stt request failed (HTTP ${response.status})`, reason: "server" })
  })

  const transcribeDetailed = Effect.fn("SttClient.transcribeDetailed")(function* (audio: AudioInput): Effect.fn.Return<Transcript, SttClientError> {
    const response = yield* call("/v1/transcribe", {
      body: audio.data,
      headers: { "content-type": audio.contentType },
      method: "POST",
    })
    if (!response.ok) {
      return yield* failure(response)
    }
    const body = yield* bodyOf(response)
    return yield* Schema.decodeUnknownEffect(TranscriptSchema)(body).pipe(
      Effect.mapError(() => new SttClientError({ message: "Invalid stt transcription response", reason: "invalid-response" }))
    )
  }, limited)

  const prepare: Effect.Effect<void, SttClientError> = Effect.gen(function* prepareEffect() {
    const response = yield* call("/v1/prepare", { method: "POST" })
    if (!response.ok) {
      return yield* failure(response)
    }
    // Nothing in a successful reply is needed; release its body so the connection is not held open.
    yield* Effect.promise(() => response.text()).pipe(Effect.ignore)
  }).pipe(limited)

  return SttClient.of({
    prepare,
    transcribe: (audio) => transcribeDetailed(audio).pipe(Effect.map((result) => result.text)),
    transcribeDetailed,
  })
}
