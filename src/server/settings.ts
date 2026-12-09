import { Array as Arr, Effect, Option, Schema } from "effect"
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http"
import { GpuUsage } from "../gpu/pressure.ts"
import { PROVIDERS, ProviderName } from "../provider/provider.ts"

export const ProviderChoice = Schema.Struct({
  name: ProviderName,
  label: Schema.String,
  current: Schema.Boolean,
})
export type ProviderChoice = typeof ProviderChoice.Type

export const NamedProvider = Schema.Struct({
  name: ProviderName,
  label: Schema.String,
})
export type NamedProvider = typeof NamedProvider.Type

export const SettingsSnapshot = Schema.Struct({
  provider: ProviderName,
  // The provider transcribing now: the chosen one, or the CPU model while the GPU is short of memory.
  active: NamedProvider,
  // Why `active` is not `provider`; null when it is.
  fallback: Schema.NullOr(Schema.String),
  // null when nvidia-smi cannot be read.
  gpu: Schema.NullOr(GpuUsage),
  providers: Schema.Array(ProviderChoice),
  mic: Schema.String,
  switchingTo: Schema.NullOr(NamedProvider),
  switchError: Schema.NullOr(Schema.String),
})
export type SettingsSnapshot = typeof SettingsSnapshot.Type

export const SetProviderRequest = Schema.Struct({
  provider: ProviderName,
})

export const SetMicRequest = Schema.Struct({
  mic: Schema.String,
})

export const providerChoices = (current: ProviderName): ReadonlyArray<ProviderChoice> =>
  Arr.map(ProviderName.literals, (name) => ({ name, label: PROVIDERS[name].label, current: name === current }))

export const SettingsClientErrorReason = Schema.Literals(["unreachable", "server", "invalid-response"])
export type SettingsClientErrorReason = typeof SettingsClientErrorReason.Type

export class SettingsClientError extends Schema.TaggedError<SettingsClientError, { readonly brand: unique symbol }>()("SettingsClientError", {
  message: Schema.String,
  reason: SettingsClientErrorReason,
}) {}

const ServerErrorSchema = Schema.fromJsonString(Schema.Struct({ message: Schema.String }))

export interface SettingsClient {
  readonly get: Effect.Effect<SettingsSnapshot, SettingsClientError, HttpClient.HttpClient>
  readonly setProvider: (provider: ProviderName) => Effect.Effect<SettingsSnapshot, SettingsClientError, HttpClient.HttpClient>
  readonly setMic: (mic: string) => Effect.Effect<SettingsSnapshot, SettingsClientError, HttpClient.HttpClient>
}

const invalidResponse = (message: string) => () => new SettingsClientError({ message, reason: "invalid-response" })

// The server explains a failure in `{ message }`; a body it cannot parse leaves only the status.
const failure = Effect.fnUntraced(function* (response: HttpClientResponse.HttpClientResponse) {
  const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""))
  const message = Option.match(Schema.decodeOption(ServerErrorSchema)(text), {
    onNone: () => `stt request failed (HTTP ${response.status})`,
    onSome: (error) => error.message,
  })
  return yield* new SettingsClientError({ message, reason: "server" })
})

// Client for stt-server's `/v1/settings` endpoints, used by the CLI so provider switches go through the server when it runs.
export const makeSettingsClient = (baseUrl: string): SettingsClient => {
  const send = Effect.fnUntraced(function* (request: HttpClientRequest.HttpClientRequest) {
    const http = yield* HttpClient.HttpClient
    const response = yield* http
      .execute(HttpClientRequest.prependUrl(request, baseUrl))
      .pipe(Effect.mapError(() => new SettingsClientError({ message: `stt-server is not reachable at ${baseUrl}`, reason: "unreachable" })))
    if (response.status < 200 || response.status >= 300) {
      return yield* failure(response)
    }
    const body = yield* response.json.pipe(Effect.mapError(invalidResponse(`Invalid stt settings response (HTTP ${response.status})`)))
    return yield* Schema.decodeUnknownEffect(SettingsSnapshot)(body).pipe(Effect.mapError(invalidResponse("Invalid stt settings response")))
  })

  const put = (path: string, body: object) =>
    HttpClientRequest.put(path).pipe(
      HttpClientRequest.bodyJson(body),
      Effect.mapError(() => new SettingsClientError({ message: "could not encode the settings request", reason: "invalid-response" })),
      Effect.flatMap(send)
    )

  return {
    get: send(HttpClientRequest.get("/v1/settings")),
    setProvider: (provider) => put("/v1/settings/provider", { provider }),
    setMic: (mic) => put("/v1/settings/mic", { mic }),
  }
}
