// `bun run release:client`: packs stt-client from the committed, pushed HEAD and publishes the tarball
// as the GitHub release `client-v<version>`, with <version> from client/package.json; bump it first.

import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Effect, FileSystem, Layer, Path, type PlatformError, Schema, String as Str } from "effect"
import type { ChildProcessSpawner } from "effect/process"
import { run } from "./command.ts"
import { RELEASE_REPO, RELEASE_TAG_PREFIX } from "./constants.ts"
import { type ClientBundleError, type CommandFailedError, UncommittedChangesError, UnpushedCommitError } from "./errors.ts"
import { packClient } from "./pack-client.ts"
import { ScriptPaths } from "./paths.ts"

const ClientManifest = Schema.Struct({ version: Schema.String })

// What git printed, without the trailing newline.
const git = (...args: ReadonlyArray<string>) => ScriptPaths.use((paths) => run("git", args, paths.projectDirectory).pipe(Effect.map(Str.trim)))

const clientVersion = Effect.fn("releaseClient.clientVersion")(function* (): Effect.fn.Return<
  string,
  Schema.SchemaError | PlatformError.PlatformError,
  FileSystem.FileSystem | ScriptPaths
> {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* ScriptPaths
  const manifest = yield* fs
    .readFileString(paths.clientFile("package.json"))
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ClientManifest))))
  return manifest.version
})

// The commit the release tags: HEAD, once it matches the working tree and the remote has it.
const releasableHead = Effect.fn("releaseClient.releasableHead")(function* (): Effect.fn.Return<
  string,
  UncommittedChangesError | UnpushedCommitError | CommandFailedError | PlatformError.PlatformError,
  ChildProcessSpawner.ChildProcessSpawner | ScriptPaths
> {
  const changes = yield* git("status", "--porcelain")
  if (changes !== "") {
    return yield* new UncommittedChangesError({ files: changes })
  }
  const commit = yield* git("rev-parse", "HEAD")
  const remoteBranches = yield* git("branch", "--remotes", "--contains", commit)
  if (remoteBranches === "") {
    return yield* new UnpushedCommitError({ commit })
  }
  return commit
})

export const releaseClient = Effect.fn("releaseClient")(function* (): Effect.fn.Return<
  void,
  UncommittedChangesError | UnpushedCommitError | ClientBundleError | CommandFailedError | Schema.SchemaError | PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | ScriptPaths
> {
  const path = yield* Path.Path
  const paths = yield* ScriptPaths
  const commit = yield* releasableHead()
  const version = yield* clientVersion()
  const tarball = yield* packClient()
  const tag = `${RELEASE_TAG_PREFIX}${version}`
  const url = `https://github.com/${RELEASE_REPO}/releases/download/${tag}/${path.basename(tarball)}`
  const notes = `bun add ${url}`
  yield* run(
    "gh",
    ["release", "create", tag, tarball, "--repo", RELEASE_REPO, "--target", commit, "--title", `STT client ${version}`, "--notes", notes],
    paths.projectDirectory
  )
  yield* Effect.logInfo(`released stt-client ${version}: ${notes}`)
})

if (import.meta.main) {
  BunRuntime.runMain(releaseClient().pipe(Effect.provide(ScriptPaths.layer.pipe(Layer.provideMerge(BunServices.layer)))))
}
