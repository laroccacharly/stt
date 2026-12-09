import { Effect } from "effect"
import * as JsonStore from "effect-lib/json-store"
import { Argument, Command } from "effect/cli"
import { Config, configStore } from "../../config/config.ts"

const keyArgument = Argument.String("key").pipe(Argument.withDescription("Key, or a dotted path to a nested key"))
const valueArgument = Argument.String("value").pipe(Argument.withDescription("JSON value, or plain text for a string"))

// `stt config get | set | unset | list`, on the config file the Paths service resolves at startup.
export const configCommand = Command.make("config").pipe(
  Command.withDescription("Read or change stt's config.json"),
  Command.withSubcommands([
    Command.make("get", { key: keyArgument }, ({ key }) => configStore.pipe(Effect.flatMap((store) => JsonStore.get(store, Config, key)))).pipe(
      Command.withDescription("Print one key of the config")
    ),
    Command.make("set", { key: keyArgument, value: valueArgument }, ({ key, value }) =>
      configStore.pipe(Effect.flatMap((store) => JsonStore.set(store, Config, key, value)))
    ).pipe(Command.withDescription("Set one key in the config, checked against its schema")),
    Command.make("unset", { key: keyArgument }, ({ key }) => configStore.pipe(Effect.flatMap((store) => JsonStore.unset(store, Config, key)))).pipe(
      Command.withDescription("Remove one optional key from the config")
    ),
    Command.make("list", {}, () => configStore.pipe(Effect.flatMap((store) => JsonStore.list(store, Config)))).pipe(
      Command.withDescription("Print the config")
    ),
  ])
)
