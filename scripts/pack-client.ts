// `bun run pack:client`: packs @laroccacharly/stt-client into dist/client as one bundled index.js and its index.d.ts.
// The bundle inlines effect-lib's portless discovery and leaves effect to the consumer, so installing the client pulls in
// neither effect-lib nor any server code.

import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Array as Arr, Duration, Effect, FileSystem, Path, type PlatformError, type Scope, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner, CommandLine } from "effect/process"
import { ClientBundleError, PackCommandError } from "./errors.ts"
import { clientDistDirectory, clientFile, projectDirectory, tscBin } from "./paths.ts"

const COMMAND_TIMEOUT = Duration.minutes(1)
const KILL_AFTER = Duration.seconds(5)

// Runs a command to the end, failing with what it printed when it exits non-zero.
const run = Effect.fn("packClient.run")(function* (
  bin: string,
  args: ReadonlyArray<string>,
  cwd: string
): Effect.fn.Return<void, PackCommandError | PlatformError.PlatformError, ChildProcessSpawner.ChildProcessSpawner> {
  const command = CommandLine.display([bin, ...args])
  const [output, exitCode] = yield* Effect.gen(function* () {
    const handle = yield* ChildProcess.make(bin, [...args], { cwd, stdin: "ignore", forceKillAfter: KILL_AFTER })
    return yield* Effect.all([Stream.mkString(Stream.decodeText(handle.all)), handle.exitCode], { concurrency: "unbounded" })
  }).pipe(Effect.scoped, Effect.timeoutOrElse({ duration: COMMAND_TIMEOUT, orElse: () => Effect.fail(new PackCommandError({ command, output: "timed out" })) }))
  if (exitCode !== 0) {
    return yield* new PackCommandError({ command, output })
  }
})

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
  PackCommandError | PlatformError.PlatformError,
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

// Builds the package in a fresh directory and packs it into `destination`, which it replaces.
export const packClient = Effect.fn("packClient")(function* (
  destination: string = clientDistDirectory
): Effect.fn.Return<
  void,
  ClientBundleError | PackCommandError | PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  const fs = yield* FileSystem.FileSystem
  yield* Effect.gen(function* () {
    const staging = yield* fs.makeTempDirectoryScoped()
    yield* bundle(staging)
    yield* declarations(staging)
    yield* manifest(staging)
    yield* fs.remove(destination, { recursive: true, force: true })
    yield* run("bun", ["pm", "pack", "--quiet", "--destination", destination], staging)
  }).pipe(Effect.scoped)
  yield* Effect.logInfo(`stt-client packed into ${destination}`)
})

if (import.meta.main) {
  BunRuntime.runMain(packClient().pipe(Effect.provide(BunServices.layer)))
}
