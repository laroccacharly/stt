import { Context, Duration, Effect, type FileSystem, Layer, Option, Schema } from "effect"
import { discover } from "effect-lib/portless/client"
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http"
import { SERVER_URL_ENV, SERVICE_NAME } from "./constants.ts"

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

const ServerErrorSchema = Schema.fromJsonString(Schema.Struct({ message: Schema.String }))

export interface AudioInput {
  readonly data: ArrayBuffer
  readonly contentType: string
}

const NOT_RUNNING = "stt-server is not running; start it with `stt service install`"

/** The running stt-server's URL: `STT_SERVER_URL` when set, else the one it wrote to `$XDG_RUNTIME_DIR/stt.url`. */
export const discoverServerUrl: Effect.Effect<string, SttClientError, FileSystem.FileSystem> = discover(SERVICE_NAME, {
  overrideEnv: SERVER_URL_ENV,
}).pipe(Effect.mapError(() => new SttClientError({ message: NOT_RUNNING, reason: "unreachable" })))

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
>()("@laroccacharly/stt-client/SttClient") {
  /** A client for the server at `baseUrl`. */
  static layer(baseUrl: string, options: SttClientOptions = {}): Layer.Layer<SttClient, never, HttpClient.HttpClient> {
    return Layer.effect(
      SttClient,
      Effect.gen(function* () {
        const http = yield* HttpClient.HttpClient
        return make(http, Effect.succeed(baseUrl), options)
      })
    )
  }

  /** A client for the stt-server running on this machine, found at each call, so it follows the server across restarts. */
  static layerDiscovered(options: SttClientOptions = {}): Layer.Layer<SttClient, never, HttpClient.HttpClient | FileSystem.FileSystem> {
    return Layer.effect(
      SttClient,
      Effect.gen(function* () {
        const http = yield* HttpClient.HttpClient
        // The FileSystem and the config (STT_SERVER_URL, XDG_RUNTIME_DIR) the layer was built with.
        const context = yield* Effect.context<FileSystem.FileSystem>()
        return make(http, discoverServerUrl.pipe(Effect.provide(context)), options)
      })
    )
  }
}

const invalidResponse = (message: string) => () => new SttClientError({ message, reason: "invalid-response" })

// The server explains a failure in `{ message }`; a body it cannot parse leaves only the status.
const failure = Effect.fn("SttClient.failure")(function* (response: HttpClientResponse.HttpClientResponse): Effect.fn.Return<never, SttClientError> {
  const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""))
  const explained = Schema.decodeOption(ServerErrorSchema)(text)
  if (Option.isSome(explained)) {
    return yield* new SttClientError({ message: explained.value.message, reason: "server" })
  }
  return yield* new SttClientError({ message: `stt request failed (HTTP ${response.status})`, reason: "server" })
})

const isOk = (response: HttpClientResponse.HttpClientResponse) => response.status >= 200 && response.status < 300

const make = (http: HttpClient.HttpClient, serverUrl: Effect.Effect<string, SttClientError>, options: SttClientOptions): SttClient["Service"] => {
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

  // A 2xx response to `request` at the server's URL; any other status fails with the server's explanation.
  const call = Effect.fn("SttClient.call")(function* (
    request: HttpClientRequest.HttpClientRequest
  ): Effect.fn.Return<HttpClientResponse.HttpClientResponse, SttClientError> {
    const baseUrl = yield* serverUrl
    const response = yield* http.execute(HttpClientRequest.prependUrl(request, baseUrl)).pipe(
      Effect.mapError(
        () =>
          new SttClientError({
            message: `stt-server is not reachable at ${baseUrl}; start it with \`stt service install\``,
            reason: "unreachable",
          })
      )
    )
    if (!isOk(response)) {
      return yield* failure(response)
    }
    return response
  })

  const transcribeDetailed = Effect.fn("SttClient.transcribeDetailed")(function* (audio: AudioInput): Effect.fn.Return<Transcript, SttClientError> {
    const request = HttpClientRequest.post("/v1/transcribe").pipe(HttpClientRequest.bodyUint8Array(new Uint8Array(audio.data), audio.contentType))
    const response = yield* call(request)
    const body = yield* response.json.pipe(Effect.mapError(invalidResponse(`Invalid stt response (HTTP ${response.status})`)))
    return yield* Schema.decodeUnknownEffect(TranscriptSchema)(body).pipe(Effect.mapError(invalidResponse("Invalid stt transcription response")))
  }, limited)

  // Nothing in a successful reply is needed; reading it releases the connection.
  const prepare = call(HttpClientRequest.post("/v1/prepare")).pipe(
    Effect.flatMap((response) => Effect.ignore(response.text)),
    limited
  )

  return SttClient.of({
    prepare,
    transcribe: (audio) => transcribeDetailed(audio).pipe(Effect.map((result) => result.text)),
    transcribeDetailed,
  })
}
