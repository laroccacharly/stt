import { Console, Effect, Option } from "effect"
import { Argument, Command, Flag, Prompt } from "effect/cli"
import { currentProvider, saveProvider } from "../../config/config.ts"
import { PROVIDERS, ProviderName } from "../../provider/provider.ts"
import { prepareLocalProvider } from "../../provider/transcriber.ts"
import { makeSettingsClient, providerChoices } from "../../server/settings.ts"
import { serverUrl } from "../toggle.ts"

const NAMES = ProviderName.literals
const NAME_WIDTH = Math.max(...NAMES.map((name) => name.length))

const marker = (name: ProviderName, current: ProviderName) => {
  if (name === current) {
    return "*"
  }
  return " "
}

const printTable = (current: ProviderName) =>
  Effect.forEach(NAMES, (name) => Console.log(`${marker(name, current)} ${name.padEnd(NAME_WIDTH)}  ${PROVIDERS[name].label}`), { discard: true })

const printJson = (current: ProviderName) => Console.log(JSON.stringify(providerChoices(current)))

const json = Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print the providers as JSON: [{ name, label, current }]"))

// Prefer stt-server when running so provider state has one owner; fall back to config.json when the service is stopped.
const activeProvider = Effect.suspend(() => makeSettingsClient(serverUrl()).get).pipe(
  Effect.map((snapshot) => snapshot.provider),
  Effect.catchIf(
    (error) => error.reason === "unreachable",
    () => currentProvider
  )
)

const list = Command.make("ls", { json }, ({ json }) =>
  activeProvider.pipe(
    Effect.flatMap((current) => {
      if (json) {
        return printJson(current)
      }
      return printTable(current)
    })
  )
).pipe(Command.withDescription("List the providers, marking the one in use"))

const choose = Effect.gen(function* () {
  const current = yield* activeProvider
  const choices = NAMES.map((name) => ({ title: name, value: name, description: PROVIDERS[name].label }))
  return yield* Prompt.run(Prompt.Select({ message: `Provider (now ${current})`, choices }))
})

const switchLocally = Effect.fnUntraced(function* (provider: ProviderName) {
  // Downloads a local model and its dependencies now, where their progress shows, rather than during a dictation.
  yield* prepareLocalProvider(provider)
  yield* saveProvider(provider)
})

const switchTo = Effect.fnUntraced(function* (provider: ProviderName) {
  yield* Effect.suspend(() => makeSettingsClient(serverUrl()).setProvider(provider)).pipe(
    Effect.asVoid,
    Effect.catchIf(
      (error) => error.reason === "unreachable",
      () => switchLocally(provider)
    )
  )
  yield* Console.log(`Using ${PROVIDERS[provider].label}`)
})

const set = Command.make("set", { provider: Argument.Literals("provider", NAMES).pipe(Argument.optional) }, ({ provider }) =>
  Option.match(provider, { onNone: () => choose, onSome: Effect.succeed }).pipe(Effect.flatMap(switchTo))
).pipe(Command.withDescription("Use this provider from now on; asks which one if not given"))

export const providerCommand = Command.make("provider").pipe(
  Command.withDescription("List or choose the transcription provider"),
  Command.withSubcommands([list, set])
)
