import { Config, Context, Effect, Layer, Path } from "effect"

const orDefault = (value: string, fallback: string): string => {
  if (value === "") {
    return fallback
  }
  return value
}

// An environment variable, or `fallback` when it is unset or empty.
const envOr = (name: string, fallback: string) =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Effect.orElseSucceed(() => ""),
    Effect.map((value) => orDefault(value, fallback))
  )

// Every path stt reads or writes, resolved once at startup from the environment.
export class Paths extends Context.Service<
  Paths,
  {
    readonly configPath: string
    readonly historyPath: string
    // Schema migrations for the history database.
    readonly migrationsDirectory: string
    // `run/`: the local models' sockets and PID files.
    readonly runtimeDirectory: string
    // uv keys a script's environment on its path, so the local models' scripts are copied to a stable place.
    readonly cacheDirectory: string
    // A local model's socket and the file recording which process owns it.
    readonly localSocketPath: (id: string) => string
    readonly localPidPath: (id: string) => string
    // A local model's Python script in this checkout, and the copy uv runs.
    readonly pythonScriptPath: (name: string) => string
    readonly cachedScriptPath: (name: string) => string
    // Hyprland's config, where `stt install` writes the End binding and requires it from hyprland.lua.
    readonly hyprBindingPath: string
    readonly hyprConfigPath: string
    // The CLI entry point, which the End binding and the stt-server service run.
    readonly cliScript: string
    // The Omarchy bar widget, linked into omarchy-shell's plugins by `stt plugin install`.
    readonly pluginDirectory: string
    readonly join: Path.Path["join"]
    readonly dirname: Path.Path["dirname"]
  }
>()("stt/paths") {
  static readonly layer: Layer.Layer<Paths, never, Path.Path> = Layer.effect(
    Paths,
    Effect.gen(function* () {
      const path = yield* Path.Path
      const home = yield* envOr("HOME", "")
      // Everything stt owns lives under `$HOME/.stt`; tests point STT_HOME at a sandbox instead.
      const root = yield* envOr("STT_HOME", path.join(home, ".stt"))

      const repository = path.join(import.meta.dir, "..")
      const runtimeDirectory = path.join(root, "run")
      const cacheDirectory = path.join(root, "cache")
      const hyprDirectory = path.join(home, ".config", "hypr")

      return Paths.of({
        configPath: path.join(root, "config.json"),
        historyPath: path.join(root, "data", "history.sqlite"),
        migrationsDirectory: path.join(repository, "migrations"),
        runtimeDirectory,
        cacheDirectory,
        localSocketPath: (id) => path.join(runtimeDirectory, `${id}.sock`),
        localPidPath: (id) => path.join(runtimeDirectory, `${id}.pid`),
        pythonScriptPath: (name) => path.join(repository, "python", name),
        cachedScriptPath: (name) => path.join(cacheDirectory, name),
        hyprBindingPath: path.join(hyprDirectory, "stt.lua"),
        hyprConfigPath: path.join(hyprDirectory, "hyprland.lua"),
        cliScript: path.join(import.meta.dir, "cli", "index.ts"),
        pluginDirectory: path.join(repository, "plugin"),
        join: path.join,
        dirname: path.dirname,
      })
    })
  )
}
