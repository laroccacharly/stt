import { Effect, Option, Schema } from "effect"
import * as JsonStore from "effect-lib/json-store"
import { Paths } from "../paths.ts"
import { DEFAULT_PROVIDER, ProviderName } from "../provider/provider.ts"

// Settings in `$XDG_CONFIG_HOME/stt/config.json`: the provider from `stt provider set`, and the PipeWire node
// name of the microphone from `stt config set mic` (or the bar widget). Both optional, so either can be set first.
export const Config = Schema.Struct({
  provider: Schema.optionalKey(ProviderName),
  mic: Schema.optionalKey(Schema.String),
})
type Config = typeof Config.Type

export const configStore = Paths.useSync((paths) => JsonStore.make(paths.configPath, Config))

const loadConfig = configStore.pipe(
  Effect.flatMap((store) => store.load),
  Effect.map(Option.getOrElse((): Config => ({})))
)

const saveConfig = (config: Config) => configStore.pipe(Effect.flatMap((store) => store.save(config)))

export const currentProvider = loadConfig.pipe(Effect.map((config) => config.provider ?? DEFAULT_PROVIDER))

// None records from PipeWire's default source.
export const currentMic = loadConfig.pipe(Effect.map((config) => Option.fromUndefinedOr(config.mic)))

export const saveProvider = (provider: ProviderName) => loadConfig.pipe(Effect.flatMap((config) => saveConfig({ ...config, provider })))

export const saveMic = (mic: Option.Option<string>) =>
  loadConfig.pipe(
    Effect.flatMap((config) => {
      if (Option.isSome(mic)) {
        return saveConfig({ ...config, mic: mic.value })
      }
      const { mic: _mic, ...rest } = config
      return saveConfig(rest)
    })
  )
