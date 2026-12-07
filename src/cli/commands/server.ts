import { Console, Effect, Option, Schema, Semaphore } from "effect"
import { CredentialsError } from "effect-lib/credentials"
import * as Portless from "effect-lib/portless"
import * as Systemd from "effect-lib/systemd"
import { Command, Flag } from "effect/cli"
import { currentMic, currentProvider, saveMic, saveProvider } from "../../config/config.ts"
import { cliScript } from "../../paths.ts"
import { PROVIDERS, type ProviderName } from "../../provider/provider.ts"
import { prepareLocalProvider, stopOtherLocalProviders, transcriberFor } from "../../provider/transcriber.ts"
import { startServer, type ApiFailure, type SettingsApi } from "../../server/server.ts"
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
          message: `${error.name} is not set for the transcription server: run \`stt login\` to store it, since the service does not inherit your shell's environment`,
          name: error.name,
          reason: error.reason,
        })
      )
  )

export const serverCommand = Command.make("serve", { port: Flag.Int("port").pipe(Flag.withDefault(0)) }, ({ port }) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<Effect.Services<ReturnType<typeof transcribeFile>>>()
    const lock = yield* Semaphore.make(1)
    // The provider the previous transcription used, so the local model is unloaded only when it changes.
    let lastProvider: ProviderName | null = null
    let switchingTo: SwitchingTo | null = null
    let switchError: string | null = null

    const settingsSnapshot: Effect.Effect<SettingsSnapshot, ApiFailure, Effect.Services<ReturnType<typeof transcribeFile>>> = Effect.gen(function* () {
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

    const server = startServer(
      {
        prepare: prepare.pipe(Effect.provide(context)),
        transcribe: (path) => transcribing((provider) => transcribeFile(path, provider)).pipe(Effect.provide(context)),
      },
      port,
      Option.some(dictations),
      Option.some(settings)
    )
    yield* Effect.addFinalizer(() => Effect.promise(() => server.stop()))
    const registry = yield* Portless.Registry
    yield* registry.register("stt", server.url.href)
    yield* Effect.logInfo(`stt server listening at ${server.url.href}`)
    return yield* Effect.never
  }).pipe(Effect.scoped)
).pipe(Command.withDescription("Serve the local transcription API and the End dictation on 127.0.0.1"))

export const SERVER_SERVICE: Systemd.ServiceConfig = {
  name: "stt-server",
  description: "STT local transcription API",
  script: cliScript,
  args: ["serve"],
  restartSec: 5,
}

export const serviceCommand = Command.make("service").pipe(
  Command.withDescription("Manage the STT systemd user service"),
  Command.withSubcommands([
    Command.make("install", {}, () => Systemd.install(SERVER_SERVICE).pipe(Effect.andThen(Console.log("Installed and started stt-server.service")))),
    Command.make("reinstall", {}, () => Systemd.reinstall(SERVER_SERVICE).pipe(Effect.andThen(Console.log("Rewrote and restarted stt-server.service")))),
    Command.make("uninstall", {}, () => Systemd.uninstall(SERVER_SERVICE).pipe(Effect.andThen(Console.log("Stopped and removed stt-server.service")))),
    Command.make("status", {}, () =>
      Systemd.isInstalled(SERVER_SERVICE).pipe(
        Effect.flatMap((installed) => {
          if (installed) return Systemd.status(SERVER_SERVICE)
          return Console.log("stt-server.service is not installed")
        })
      )
    ),
  ])
)
