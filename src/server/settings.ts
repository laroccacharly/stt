import { Effect, Option, Schema } from "effect"
import { PROVIDERS, ProviderName } from "../provider/provider.ts"

export const ProviderChoice = Schema.Struct({
  name: ProviderName,
  label: Schema.String,
  current: Schema.Boolean,
})
export type ProviderChoice = typeof ProviderChoice.Type

export const SwitchingTo = Schema.Struct({
  name: ProviderName,
  label: Schema.String,
})
export type SwitchingTo = typeof SwitchingTo.Type

export const SettingsSnapshot = Schema.Struct({
  provider: ProviderName,
  providers: Schema.Array(ProviderChoice),
  mic: Schema.String,
  switchingTo: Schema.NullOr(SwitchingTo),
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
  ProviderName.literals.map((name) => ({ name, label: PROVIDERS[name].label, current: name === current }))

export const SettingsClientErrorReason = Schema.Literals(["unreachable", "server", "invalid-response"])
export type SettingsClientErrorReason = typeof SettingsClientErrorReason.Type

export class SettingsClientError extends Schema.TaggedError<SettingsClientError>()("SettingsClientError", {
  message: Schema.String,
  reason: SettingsClientErrorReason,
}) {}

const ServerErrorSchema = Schema.Struct({ message: Schema.String })

export interface SettingsClient {
  readonly get: Effect.Effect<SettingsSnapshot, SettingsClientError>
  readonly setProvider: (provider: ProviderName) => Effect.Effect<SettingsSnapshot, SettingsClientError>
  readonly setMic: (mic: string) => Effect.Effect<SettingsSnapshot, SettingsClientError>
}

// Client for stt-server's `/v1/settings` endpoints, used by the CLI so provider switches go through the server when it runs.
export const makeSettingsClient = (baseUrl: string): SettingsClient => {
  const send = Effect.fnUntraced(function* (path: string, init?: RequestInit) {
    const response = yield* Effect.tryPromise({
      try: (signal) => fetch(new URL(path, baseUrl), { ...init, signal }),
      catch: () => new SettingsClientError({ message: `stt-server is not reachable at ${baseUrl}`, reason: "unreachable" }),
    })
    const body = yield* Effect.tryPromise({
      try: () => response.json(),
      catch: () => new SettingsClientError({ message: `Invalid stt settings response (HTTP ${response.status})`, reason: "invalid-response" }),
    })
    if (!response.ok) {
      const error = Schema.decodeUnknownOption(ServerErrorSchema)(body)
      const message = Option.match(error, { onNone: () => `stt request failed (HTTP ${response.status})`, onSome: (e) => e.message })
      return yield* new SettingsClientError({ message, reason: "server" })
    }
    return yield* Schema.decodeUnknownEffect(SettingsSnapshot)(body).pipe(
      Effect.mapError(() => new SettingsClientError({ message: "Invalid stt settings response", reason: "invalid-response" }))
    )
  })

  return {
    get: send("/v1/settings"),
    setProvider: (provider) =>
      send("/v1/settings/provider", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider }),
      }),
    setMic: (mic) =>
      send("/v1/settings/mic", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mic }),
      }),
  }
}
