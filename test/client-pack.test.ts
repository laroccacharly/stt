import { expect, test } from "bun:test"
import { BunServices } from "@effect/platform-bun"
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from "effect"
import { testRegistry } from "effect-lib/portless/testing"
import { FetchHttpClient } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import type * as Client from "../client/index.ts"
import { packClient } from "../scripts/pack-client.ts"
import { runTest, stubServer } from "./harness.ts"
import { TestPaths } from "./paths.ts"

const Manifest = Schema.Struct({
  peerDependencies: Schema.Record(Schema.String, Schema.String),
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
})

const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(Manifest))

// The packed tarball, unpacked where its only neighbour is effect, as in a consumer's node_modules.
const unpackForConsumer = Effect.fn("clientPack.unpackForConsumer")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const testPaths = yield* TestPaths
  const dist = path.join(root, "dist")
  yield* packClient(dist)
  const [tarball = ""] = yield* fs.readDirectory(dist)
  const extracted = path.join(root, "consumer", "stt-client")
  yield* fs.makeDirectory(extracted, { recursive: true })
  yield* spawner.exitCode(ChildProcess.make("tar", ["xzf", path.join(dist, tarball), "--strip-components=1", "-C", extracted], { stdin: "ignore" }))
  yield* fs.makeDirectory(path.join(root, "consumer", "node_modules"))
  yield* fs.symlink(testPaths.effectPackage, path.join(root, "consumer", "node_modules", "effect"))
  return extracted
})

test("the packed client bundles portless discovery, needs only effect, and finds a running stt-server", () =>
  runTest(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const server = yield* stubServer(() => Response.json({ text: "packed" }))
      const extracted = yield* unpackForConsumer(root)

      const manifest = yield* fs.readFileString(path.join(extracted, "package.json")).pipe(Effect.flatMap(decodeManifest))
      expect(manifest.peerDependencies).toEqual({ effect: "^4.1.1" })
      expect(manifest.dependencies).toBeUndefined()
      const bundle = yield* fs.readFileString(path.join(extracted, "index.js"))
      const declarations = yield* fs.readFileString(path.join(extracted, "index.d.ts"))
      expect(bundle).not.toContain('from "effect-lib')
      expect(declarations).not.toContain("effect-lib")

      const packed = yield* Effect.promise((): Promise<typeof Client> => import(path.join(extracted, "index.js")))
      const portless = testRegistry(path.join(root, "portless"))
      yield* portless.fakeService("stt", server.url.origin)
      const services = Layer.mergeAll(BunServices.layer, FetchHttpClient.layer, ConfigProvider.layer(ConfigProvider.fromUnknown(portless.env)))
      const stt = yield* Effect.service(packed.SttClient).pipe(Effect.provide(packed.SttClient.layerDiscovered().pipe(Layer.provide(services))))
      const text = yield* stt.transcribe({ data: new Uint8Array([1]).buffer, contentType: "audio/webm" })
      expect(text).toBe("packed")
    })
  ))
