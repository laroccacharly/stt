import { Effect, Layer, Option, type Path, Schema, type Scope, Semaphore } from "effect"
import { CredentialsError } from "effect-lib/credentials"
import * as Systemd from "effect-lib/systemd"
import { Command } from "effect/cli"
import type { Microphone } from "../../audio/microphone.ts"
import { currentMic, currentProvider, saveMic, saveProvider } from "../../config/config.ts"
import type { Notifier } from "../../desktop/notifier.ts"
import type { Paster } from "../../desktop/paster.ts"
import type { History } from "../../history/history.ts"
import { PROVIDERS, type ProviderName } from "../../provider/provider.ts"
import { prepareLocalProvider, stopOtherLocalProviders, transcriberFor } from "../../provider/transcriber.ts"
import { Apis, serverLayer, type ApiFailure, type SettingsApi } from "../../server/server.ts"
import { providerChoices, type SettingsSnapshot, type SwitchingTo } from "../../server/settings.ts"
import { dictate, makeDictations } from "../../session/dictation.ts"
import { transcribeFile, transcribePcm } from "../../session/transcribe-file.ts"

// A service does not inherit the shell's environment, so a key exported there never reaches it.
const withLoginHint = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | CredentialsError, R> =>
  Effect.catchIf(
    effect,
    (error): error is E & CredentialsError => Schema.is(CredentialsError)(error) && error.reason === "missing",
    (error) =>
      Effect.fail(
        new CredentialsError({
          message: `${error.secret} is not set for the transcription server: run \`stt login\` to store it, since the service does not inherit your shell's environment`,
          secret: error.secret,
          reason: error.reason,
        })
      )
  )

type ServeServices = Effect.Services<ReturnType<typeof transcribeFile>>

// The transcription, dictation and settings APIs, which share one transcription lock and the current provider.
const makeApis = Effect.fn("stt.makeApis")(function* (): Effect.fn.Return<
  Apis["Service"],
  never,
  ServeServices | Path.Path | Microphone | Notifier | Paster | History | Scope.Scope
> {
  const context = yield* Effect.context<ServeServices>()
  const lock = yield* Semaphore.make(1)
  // The provider the previous transcription used, so the local model is unloaded only when it changes.
  let lastProvider: ProviderName | null = null
  let switchingTo: SwitchingTo | null = null
  let switchError: string | null = null

  const settingsSnapshot: Effect.Effect<SettingsSnapshot, ApiFailure, ServeServices> = Effect.gen(function* () {
    const provider = yield* currentProvider
    const mic = yield* currentMic
    return {
      provider,
      providers: providerChoices(provider),
      mic: Option.getOrElse(mic, () => ""),
      switchingTo,
      switchError,
    }
  })

  const settings: SettingsApi = {
    get: settingsSnapshot.pipe(Effect.provide(context)),
    setMic: (mic) => saveMic(Option.filter(Option.some(mic), (value) => value !== "")).pipe(Effect.andThen(settingsSnapshot), Effect.provide(context)),
    setProvider: Effect.fn("stt.setProvider")(function* (provider: ProviderName) {
      if (switchingTo !== null) {
        return yield* Effect.fail({ message: `Already switching to ${switchingTo.label}`, status: 409 })
      }
      const current = yield* currentProvider
      if (current === provider) {
        switchError = null
        return yield* settingsSnapshot
      }
      switchingTo = { name: provider, label: PROVIDERS[provider].label }
      switchError = null
      // Prepare (download dependencies/weights) outside the transcription lock so active dictations aren't blocked.
      yield* Effect.gen(function* () {
        yield* prepareLocalProvider(provider)
        yield* lock.withPermit(
          Effect.gen(function* () {
            yield* saveProvider(provider)
            yield* stopOtherLocalProviders(provider)
            lastProvider = provider
          })
        )
      }).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            switchError = error.message
          })
        ),
        Effect.ensuring(
          Effect.sync(() => {
            switchingTo = null
          })
        )
      )
      return yield* settingsSnapshot
    }, Effect.provide(context)),
  }

  // One transcription at a time, with the current provider.
  const transcribing = <A, E, R>(run: (provider: ProviderName) => Effect.Effect<A, E, R>) =>
    withLoginHint(
      Effect.gen(function* () {
        const provider = yield* currentProvider
        if (provider !== lastProvider) {
          yield* stopOtherLocalProviders(provider)
          lastProvider = provider
        }
        const text = yield* run(provider)
        return { text, provider, model: PROVIDERS[provider].model }
      })
    ).pipe((effect) => lock.withPermit(effect))

  // Preparing participates in provider switching too, so an unused model cannot remain loaded.
  const prepare = transcribing((provider) =>
    Effect.gen(function* () {
      const transcriber = yield* transcriberFor(provider)
      yield* transcriber.prepare
    })
  ).pipe(Effect.asVoid)

  const dictations = yield* makeDictations((stop, display) =>
    dictate(stop, display, { prepare, transcribe: (pcm) => transcribing((provider) => transcribePcm(pcm, provider)) })
  )

  return {
    transcription: {
      prepare: prepare.pipe(Effect.provide(context)),
      transcribe: (path) => transcribing((provider) => transcribeFile(path, provider)).pipe(Effect.provide(context)),
    },
    dictation: Option.some(dictations),
    settings: Option.some(settings),
  }
})

// The API and the End dictation on 127.0.0.1 at a port the OS picks, registered with portless until interrupted.
const serve = Layer.launch(serverLayer.pipe(Layer.provide(Layer.effect(Apis, makeApis()))))

export const serverCommand = Command.make("serve", {}, () => serve).pipe(
  Command.withDescription("Serve the local transcription API and the End dictation on 127.0.0.1")
)

export const serviceCommand = Systemd.serviceCommand({
  name: "stt-server",
  description: "STT local transcription API",
  run: serve,
  restartSec: 5,
})
