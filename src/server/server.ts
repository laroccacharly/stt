import { Array as Arr, Cause, Effect, FileSystem, Option, Path, Schema, type Scope, String as Str } from "effect"
import { loopbackOnly } from "effect-lib/portless"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import type { ProviderName } from "../provider/provider.ts"
import type { DictationState } from "../session/dictation.ts"
import { SetMicRequest, SetProviderRequest, type SettingsSnapshot } from "./settings.ts"

// Long videos go through here, so the body is streamed to disk instead of held in memory.
const MAX_BYTES = 512 * 1024 * 1024

// Every pipeline error carries a message for the caller and an optional HTTP status (default 502).
export interface ApiFailure {
  readonly message: string
  readonly status?: number
}

export interface SettingsApi {
  readonly get: Effect.Effect<SettingsSnapshot, ApiFailure>
  readonly setProvider: (provider: ProviderName) => Effect.Effect<SettingsSnapshot, ApiFailure>
  readonly setMic: (mic: string) => Effect.Effect<SettingsSnapshot, ApiFailure>
}

export interface Transcript {
  readonly model: string
  readonly provider: string
  readonly text: string
}

export interface TranscriptionApi {
  // Loads the local model or checks the key the next transcription needs.
  readonly prepare: Effect.Effect<void, ApiFailure>
  // The transcript of the audio or video file at `path`, with the provider that made it.
  readonly transcribe: (path: string) => Effect.Effect<Transcript, ApiFailure>
}

// The dictation End toggles, which the server runs so a key press does not wait for a process to start.
export interface DictationApi {
  // `display` is the Wayland socket of the session that pressed End.
  readonly toggle: (display: Option.Option<string>) => Effect.Effect<DictationState>
  // Drops the dictation without pasting or saving it.
  readonly cancel: Effect.Effect<DictationState>
  readonly state: Effect.Effect<DictationState>
}

const ToggleRequest = Schema.Struct({ display: Schema.optional(Schema.String) })

const json = (body: object, status = 200) => HttpServerResponse.fromWeb(Response.json(body, { status }))

const failed = (failure: ApiFailure) => json({ message: failure.message }, failure.status ?? 502)

// Expected failures keep their message; a defect gets a generic one.
const answered = (effect: Effect.Effect<HttpServerResponse.HttpServerResponse, ApiFailure>) =>
  effect.pipe(
    Effect.catch((failure) => Effect.succeed(failed(failure))),
    Effect.catchCause((cause) => Effect.logError("transcription failed", Cause.pretty(cause)).pipe(Effect.as(failed({ message: "Transcription failed" }))))
  )

const MEDIA_PREFIXES = ["audio/", "video/", "application/octet-stream"]

const isMedia = (contentType: string) => Arr.some(MEDIA_PREFIXES, (prefix) => Str.startsWith(prefix)(contentType))

const notStored = (cause: { readonly message: string }): ApiFailure => ({ message: `could not store the upload: ${cause.message}` })

const transcribeRoute = (api: TranscriptionApi, fs: FileSystem.FileSystem, paths: Path.Path) => {
  // The upload in a private directory, removed with everything in it when the request ends.
  const storeUpload = Effect.fn("server.storeUpload")(function* (
    request: HttpServerRequest.HttpServerRequest
  ): Effect.fn.Return<{ readonly path: string; readonly size: number }, ApiFailure, Scope.Scope> {
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "stt-request-" }).pipe(Effect.mapError(notStored))
    const path = paths.join(directory, "audio")
    const web = yield* HttpServerRequest.toWeb(request).pipe(Effect.mapError((error) => ({ message: error.message })))
    yield* Effect.tryPromise({ try: () => Bun.write(path, web), catch: (cause) => ({ message: `could not store the upload: ${String(cause)}` }) })
    // Bun enforces maxRequestBodySize, so the body is already within the limit here.
    const info = yield* fs.stat(path).pipe(Effect.mapError(notStored))
    return { path, size: Number(info.size) }
  })

  return HttpRouter.route("POST", "/v1/transcribe", (request) => {
    const contentType = Str.toLowerCase(request.headers["content-type"] ?? "")
    if (!isMedia(contentType)) {
      return Effect.succeed(json({ message: "Expected audio or video" }, 415))
    }
    return answered(
      Effect.gen(function* () {
        const upload = yield* storeUpload(request)
        if (upload.size === 0) {
          return json({ message: "Recording is empty" }, 400)
        }
        const transcript = yield* api.transcribe(upload.path)
        return json(transcript)
      }).pipe(Effect.scoped)
    )
  })
}

const dictationRoutes = (dictation: DictationApi) => [
  HttpRouter.route("GET", "/v1/dictation", dictation.state.pipe(Effect.map((state) => json({ state })))),
  HttpRouter.route("POST", "/v1/dictation/cancel", loopbackOnly(dictation.cancel.pipe(Effect.map((state) => json({ state }))))),
  HttpRouter.route(
    "POST",
    "/v1/dictation/toggle",
    loopbackOnly((request) =>
      request.json.pipe(
        Effect.orElseSucceed(() => ({})),
        Effect.flatMap(Schema.decodeUnknownEffect(ToggleRequest)),
        Effect.flatMap(({ display }) => dictation.toggle(Option.fromUndefinedOr(display))),
        Effect.map((state) => json({ state })),
        Effect.orElseSucceed(() => json({ message: 'Expected {"display"?: string}' }, 400))
      )
    )
  ),
]

const settingsRoutes = (settings: SettingsApi) => [
  HttpRouter.route("GET", "/v1/settings", loopbackOnly(answered(settings.get.pipe(Effect.map((snapshot) => json(snapshot)))))),
  HttpRouter.route(
    "PUT",
    "/v1/settings/provider",
    loopbackOnly((request) =>
      request.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(SetProviderRequest)),
        Effect.matchEffect({
          onFailure: () => Effect.succeed(json({ message: 'Expected {"provider": string}' }, 400)),
          onSuccess: ({ provider }) => answered(settings.setProvider(provider).pipe(Effect.map((snapshot) => json(snapshot)))),
        })
      )
    )
  ),
  HttpRouter.route(
    "PUT",
    "/v1/settings/mic",
    loopbackOnly((request) =>
      request.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(SetMicRequest)),
        Effect.matchEffect({
          onFailure: () => Effect.succeed(json({ message: 'Expected {"mic": string}' }, 400)),
          onSuccess: ({ mic }) => answered(settings.setMic(mic).pipe(Effect.map((snapshot) => json(snapshot)))),
        })
      )
    )
  ),
]

const routes = (
  api: TranscriptionApi,
  dictation: Option.Option<DictationApi>,
  settings: Option.Option<SettingsApi>,
  fs: FileSystem.FileSystem,
  paths: Path.Path
) => [
  ...Option.match(dictation, { onNone: () => [], onSome: dictationRoutes }),
  ...Option.match(settings, { onNone: () => [], onSome: settingsRoutes }),
  HttpRouter.route("GET", "/health", Effect.succeed(json({ ok: true }))),
  HttpRouter.route("POST", "/v1/prepare", answered(api.prepare.pipe(Effect.as(json({}))))),
  transcribeRoute(api, fs, paths),
  HttpRouter.route("*", "*", Effect.succeed(json({ message: "Not found" }, 404))),
]

export interface RunningServer {
  readonly url: URL
}

// The transcription API on 127.0.0.1 until the scope closes, which closes the listener and the router's runtime.
export const startServer = Effect.fn("server.start")(function* (
  api: TranscriptionApi,
  port = 0,
  dictation: Option.Option<DictationApi> = Option.none(),
  settings: Option.Option<SettingsApi> = Option.none()
): Effect.fn.Return<RunningServer, never, FileSystem.FileSystem | Path.Path | Scope.Scope> {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  const http = yield* Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(HttpRouter.addAll(routes(api, dictation, settings, fs, paths)), { disableLogger: true })),
    (handler) => Effect.promise(() => handler.dispose())
  )
  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port,
        maxRequestBodySize: MAX_BYTES,
        // A long file or a cold model load keeps a request silent for minutes; Bun would close it after 10 s.
        idleTimeout: 0,
        fetch: (request) => http.handler(request),
      })
    ),
    (running) => Effect.promise(() => running.stop(true))
  )
  return { url: server.url }
})
