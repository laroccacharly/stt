import { Context, Effect, Layer, Path } from "effect"

// The paths the tests read, all in this checkout.
export class TestPaths extends Context.Service<
  TestPaths,
  {
    // The CLI entry point the tests run.
    readonly cli: string
    readonly migrations: string
    readonly modelJs: string
    readonly effectPackage: string
    readonly fixture: (name: string) => string
  }
>()("stt/test/paths/TestPaths") {
  static readonly layer: Layer.Layer<TestPaths, never, Path.Path> = Layer.effect(
    TestPaths,
    Effect.gen(function* () {
      const path = yield* Path.Path
      const root = path.join(import.meta.dir, "..")
      return TestPaths.of({
        cli: path.join(root, "src", "cli", "index.ts"),
        migrations: path.join(root, "migrations"),
        modelJs: path.join(root, "plugin", "Model.js"),
        effectPackage: path.join(root, "node_modules", "effect"),
        fixture: (name) => path.join(import.meta.dir, "fixtures", name),
      })
    })
  )
}
