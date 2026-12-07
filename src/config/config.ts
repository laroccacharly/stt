import { Effect, Option, Schema } from "effect"
import * as JsonStore from "effect-lib/json-store"
import { configPath } from "../paths.ts"
import { DEFAULT_PROVIDER, ProviderName } from "../provider/provider.ts"

// Settings in `$XDG_CONFIG_HOME/stt/config.json`: the provider from `stt provider set`, and the PipeWire node
// name of the microphone from `stt config set mic` (or the bar widget). Both optional, so either can be set first.
export const Config = Schema.Struct({
  provider: Schema.optionalKey(ProviderName),
  mic: Schema.optionalKey(Schema.String),
})
type Config = typeof Config.Type

export const configStore = JsonStore.make(configPath(), Config)

const loadConfig = configStore.load.pipe(Effect.map(Option.getOrElse((): Config => ({}))))

export const currentProvider = loadConfig.pipe(Effect.map((config) => config.provider ?? DEFAULT_PROVIDER))

// None records from PipeWire's default source.
export const currentMic = loadConfig.pipe(Effect.map((config) => Option.fromUndefinedOr(config.mic)))

export const saveProvider = (provider: ProviderName) => loadConfig.pipe(Effect.flatMap((config) => configStore.save({ ...config, provider })))

export const saveMic = (mic: Option.Option<string>) =>
  loadConfig.pipe(
    Effect.flatMap((config) => {
      if (Option.isSome(mic)) {
        return configStore.save({ ...config, mic: mic.value })
      }
      const { mic: _mic, ...rest } = config
      return configStore.save(rest)
    })
  )
