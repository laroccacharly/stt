import { Array as Arr, Console, Effect, FileSystem, Schema, String as Str } from "effect"
import * as Systemd from "effect-lib/systemd"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { Paths } from "../paths.ts"

export class HyprlandError extends Schema.TaggedError<HyprlandError, { readonly brand: unique symbol }>()("HyprlandError", {
  message: Schema.String,
}) {}

const REQUIRE_LINE = `require("hypr.stt")`

const failed = (cause: { readonly message: string }) => new HyprlandError({ message: cause.message })

// Absolute paths: Hyprland's PATH depends on how the session was started (greetd does not read ~/.bashrc), so it may lack bun's global bin.
const binding = (bun: string, cliScript: string) => `o.bind("END", "Toggle speech to text", "${bun} ${cliScript} toggle")`

const isRequireLine = (line: string) => Str.trim(line) === REQUIRE_LINE

const withRequireLine = (config: string) => {
  if (Arr.some(Str.split(config, "\n"), isRequireLine)) {
    return config
  }
  if (config === "" || Str.endsWith("\n")(config)) {
    return `${config}${REQUIRE_LINE}\n`
  }
  return `${config}\n${REQUIRE_LINE}\n`
}

const withoutRequireLine = (config: string) =>
  Arr.join(
    Arr.filter(Str.split(config, "\n"), (line) => !isRequireLine(line)),
    "\n"
  )

const reload = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const code = yield* spawner.exitCode(ChildProcess.make("hyprctl", ["reload"], { stdout: "ignore" })).pipe(Effect.mapError(failed))
  if (code !== 0) {
    return yield* new HyprlandError({ message: "hyprctl reload failed" })
  }
})

const rewriteConfig = Effect.fnUntraced(function* (change: (config: string) => string) {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Paths
  const config = yield* fs.readFileString(paths.hyprConfigPath).pipe(Effect.mapError(failed))
  const changed = change(config)
  if (changed !== config) {
    yield* fs.writeFileString(paths.hyprConfigPath, changed).pipe(Effect.mapError(failed))
  }
})

// Binds End to `stt toggle` in Hyprland.
export const install = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Paths
  const bun = yield* Systemd.stableBun().pipe(Effect.mapError(failed))
  yield* fs.writeFileString(paths.hyprBindingPath, `${binding(bun, paths.cliScript)}\n`).pipe(Effect.mapError(failed))
  yield* rewriteConfig(withRequireLine)
  yield* reload
  yield* Console.log(`Installed the End binding in ${paths.hyprBindingPath}`)
})

export const uninstall = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Paths
  yield* rewriteConfig(withoutRequireLine)
  yield* fs.remove(paths.hyprBindingPath, { force: true }).pipe(Effect.mapError(failed))
  yield* reload
  yield* Console.log("Removed the End binding")
})
