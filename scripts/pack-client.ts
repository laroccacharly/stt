// `bun run pack:client`: packs stt-client into dist/client as one bundled index.js and its index.d.ts.
// The bundle inlines effect-lib's portless discovery and leaves effect to the consumer, so installing the client pulls in
// neither effect-lib nor any server code.

import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Array as Arr, Effect, FileSystem, Path, type PlatformError, type Scope } from "effect"
import type { ChildProcessSpawner } from "effect/process"
import { run } from "./command.ts"
import { ClientBundleError, type CommandFailedError } from "./errors.ts"
import { clientDistDirectory, clientFile, projectDirectory, tscBin } from "./paths.ts"

const bundle = Effect.fn("packClient.bundle")(function* (staging: string): Effect.fn.Return<void, ClientBundleError> {
  const built = yield* Effect.tryPromise({
    try: () => Bun.build({ entrypoints: [clientFile("index.ts")], outdir: staging, target: "node", format: "esm", external: ["effect", "effect/*"] }),
    catch: (cause) => new ClientBundleError({ logs: String(cause) }),
  })
  if (!built.success) {
    return yield* new ClientBundleError({
      logs: Arr.join(
        Arr.map(built.logs, (log) => log.message),
        "\n"
      ),
    })
  }
})

// Only index.d.ts is shipped: it names effect's types alone, so consumers need no effect-lib types either.
const declarations = Effect.fn("packClient.declarations")(function* (
  staging: string
): Effect.fn.Return<
  void,
  CommandFailedError | PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const typesDir = yield* fs.makeTempDirectoryScoped()
  const flags = ["--declaration", "--emitDeclarationOnly", "--allowImportingTsExtensions", "--module", "esnext", "--moduleResolution", "bundler"]
  const checks = ["--target", "esnext", "--strict", "--skipLibCheck", "--types", "bun"]
  yield* run(tscBin, ["--ignoreConfig", ...flags, ...checks, "--outDir", typesDir, clientFile("index.ts")], projectDirectory)
  yield* fs.copyFile(path.join(typesDir, "index.d.ts"), path.join(staging, "index.d.ts"))
})

const manifest = Effect.fn("packClient.manifest")(function* (
  staging: string
): Effect.fn.Return<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.copyFile(clientFile("package.json"), path.join(staging, "package.json"))
  yield* fs.copyFile(clientFile("README.md"), path.join(staging, "README.md"))
})

// Builds the package in a fresh directory and packs it into `destination`, which it replaces; returns the tarball's path.
export const packClient = Effect.fn("packClient")(function* (
  destination: string = clientDistDirectory
): Effect.fn.Return<
  string,
  ClientBundleError | CommandFailedError | PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* Effect.gen(function* () {
    const staging = yield* fs.makeTempDirectoryScoped()
    yield* bundle(staging)
    yield* declarations(staging)
    yield* manifest(staging)
    yield* fs.remove(destination, { recursive: true, force: true })
    yield* run("bun", ["pm", "pack", "--quiet", "--destination", destination], staging)
  }).pipe(Effect.scoped)
  const [tarball = ""] = yield* fs.readDirectory(destination)
  const tarballPath = path.join(destination, tarball)
  yield* Effect.logInfo(`stt-client packed into ${tarballPath}`)
  return tarballPath
})

if (import.meta.main) {
  BunRuntime.runMain(packClient().pipe(Effect.provide(BunServices.layer)))
}
