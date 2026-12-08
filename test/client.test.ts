import { expect, test } from "bun:test"
import { BunServices } from "@effect/platform-bun"
import { ConfigProvider, Effect, FileSystem, Layer } from "effect"
import { type TestRegistry, testRegistry } from "effect-lib/portless/testing"
import { FetchHttpClient } from "effect/http"
import { SttClient } from "../client/index.ts"
import { runTest, stubServer } from "./harness.ts"

const AUDIO = { data: new Uint8Array([1, 2]).buffer, contentType: "audio/webm" }

// A client that discovers the server in `portless`'s runtime directory, as it would in $XDG_RUNTIME_DIR.
const discoveredIn = (portless: TestRegistry) =>
  SttClient.layerDiscovered().pipe(
    Layer.provide(Layer.mergeAll(BunServices.layer, FetchHttpClient.layer, ConfigProvider.layer(ConfigProvider.fromUnknown(portless.env))))
  )

const clientAt = (url: string, options?: Parameters<typeof SttClient.layer>[1]) => Effect.service(SttClient).pipe(Effect.provide(SttClient.layer(url, options)))

// What the stub received: the path, content type and bytes of each request.
interface Received {
  readonly path: string
  readonly contentType: string | null
  readonly bytes: ReadonlyArray<number>
}

test("sends audio and returns the transcript", () =>
  runTest(
    Effect.gen(function* () {
      const received: Array<Received> = []
      const server = yield* stubServer((request) =>
        request.arrayBuffer().then((body) => {
          received.push({ path: new URL(request.url).pathname, contentType: request.headers.get("content-type"), bytes: [...new Uint8Array(body)] })
          return Response.json({ text: "hello" })
        })
      )
      const stt = yield* clientAt(server.url.href)

      const text = yield* stt.transcribe(AUDIO)
      const detailed = yield* stt.transcribeDetailed(AUDIO)

      expect(text).toBe("hello")
      expect(detailed).toEqual({ text: "hello" })
      expect(received[0]).toEqual({ path: "/v1/transcribe", contentType: "audio/webm", bytes: [1, 2] })
    })
  ))

test("prepares the server before recording", () =>
  runTest(
    Effect.gen(function* () {
      const requests: Array<string> = []
      const server = yield* stubServer((request) => {
        requests.push(`${request.method} ${new URL(request.url).pathname}`)
        return Response.json({})
      })
      const stt = yield* clientAt(server.url.href)

      yield* stt.prepare

      expect(requests).toEqual(["POST /v1/prepare"])
    })
  ))

test("reports the server's explanation of a failure", () =>
  runTest(
    Effect.gen(function* () {
      const server = yield* stubServer(() => Response.json({ message: "Model unavailable" }, { status: 503 }))
      const stt = yield* clientAt(server.url.href)

      const error = yield* Effect.flip(stt.prepare)

      expect(error.message).toBe("Model unavailable")
      expect(error.reason).toBe("server")
    })
  ))

test("reports an unreachable server with an actionable message", () =>
  runTest(
    Effect.gen(function* () {
      // A port that was free a moment ago, with nothing listening on it now.
      const url = yield* stubServer(() => new Response()).pipe(
        Effect.map((server) => server.url.href),
        Effect.scoped
      )
      const stt = yield* clientAt(url)

      const error = yield* Effect.flip(stt.prepare)

      expect(error.reason).toBe("unreachable")
      expect(error.message).toBe(`stt-server is not reachable at ${url}; start it with \`stt service install\``)
    })
  ))

test("reports a server that does not answer in time", () =>
  runTest(
    Effect.gen(function* () {
      const server = yield* stubServer(() => Bun.sleep(60_000).then(() => new Response()))
      const stt = yield* clientAt(server.url.href, { timeout: "100 millis" })

      const error = yield* Effect.flip(stt.prepare)

      expect(error.reason).toBe("timeout")
      expect(error.message).toContain("did not answer within")
    })
  ))

test("reports a reply body it cannot decode", () =>
  runTest(
    Effect.gen(function* () {
      const server = yield* stubServer(() => new Response("not json"))
      const stt = yield* clientAt(server.url.href)

      const error = yield* Effect.flip(stt.transcribeDetailed(AUDIO))

      expect(error.reason).toBe("invalid-response")
    })
  ))

test("a discovered client follows the URL stt-server writes to stt.url, and says when it is not running", () =>
  runTest(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const root = yield* fs.makeTempDirectoryScoped()
      const portless = testRegistry(root)
      const server = yield* stubServer(() => Response.json({}))
      const stt = yield* Effect.service(SttClient).pipe(Effect.provide(discoveredIn(portless)))

      const missing = yield* Effect.flip(stt.prepare)
      expect(missing.message).toBe("stt-server is not running; start it with `stt service install`")

      yield* portless.fakeService("stt", server.url.origin)
      yield* stt.prepare
    })
  ))
