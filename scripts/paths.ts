import { Context, Effect, Layer, Path } from "effect"

// The paths the release scripts read and write, all in this checkout.
export class ScriptPaths extends Context.Service<
  ScriptPaths,
  {
    readonly projectDirectory: string
    readonly clientFile: (name: string) => string
    // Where `bun run pack:client` puts the tarball.
    readonly clientDistDirectory: string
    readonly tscBin: string
  }
>()("stt/scripts/paths/ScriptPaths") {
  static readonly layer: Layer.Layer<ScriptPaths, never, Path.Path> = Layer.effect(
    ScriptPaths,
    Effect.gen(function* () {
      const path = yield* Path.Path
      const projectDirectory = path.join(import.meta.dir, "..")
      return ScriptPaths.of({
        projectDirectory,
        clientFile: (name) => path.join(projectDirectory, "client", name),
        clientDistDirectory: path.join(projectDirectory, "dist", "client"),
        tscBin: path.join(projectDirectory, "node_modules", ".bin", "tsc"),
      })
    })
  )
}
