import { BunServices } from "@effect/platform-bun"
import { Effect, Layer, Option, Schema, type Scope } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { ScriptPaths } from "../scripts/paths.ts"
import { TestPaths } from "./paths.ts"

// What every test runs with: the platform, fetch for HTTP, and the paths of this checkout.
export const TestServices = Layer.mergeAll(TestPaths.layer, ScriptPaths.layer).pipe(
  Layer.provideMerge(Layer.mergeAll(BunServices.layer, FetchHttpClient.layer))
)
export type TestServices = Layer.Success<typeof TestServices>

// Runs a test's Effect, closing its scope, and with it its sandboxes and fakes, when it ends.
export const runTest = <A, E>(body: Effect.Effect<A, E, TestServices | Scope.Scope>): Promise<A> =>
  body.pipe(Effect.scoped, Effect.provide(TestServices), Effect.runPromise)

export interface Reply {
  readonly status: number
  // The parsed body, or null when it is not JSON.
  readonly body: Schema.Json
}

export interface RequestOptions {
  readonly method?: "GET" | "POST" | "PUT"
  readonly headers?: Readonly<Record<string, string>>
  readonly json?: object
  readonly bytes?: { readonly data: Uint8Array; readonly contentType: string }
}

const decodeJson = Schema.decodeOption(Schema.fromJsonString(Schema.Json))

const withBody = (request: HttpClientRequest.HttpClientRequest, options: RequestOptions) => {
  if (options.json !== undefined) {
    return HttpClientRequest.bodyJsonUnsafe(request, options.json)
  }
  if (options.bytes !== undefined) {
    return HttpClientRequest.bodyUint8Array(request, options.bytes.data, options.bytes.contentType)
  }
  return request
}

// Sends one request and reads the whole reply.
export const request = Effect.fn("test.request")(function* (url: string, options: RequestOptions = {}) {
  const http = yield* HttpClient.HttpClient
  const base = HttpClientRequest.make(options.method ?? "GET")(url).pipe(HttpClientRequest.setHeaders(options.headers ?? {}))
  const response = yield* http.execute(withBody(base, options))
  const text = yield* response.text
  const reply: Reply = { status: response.status, body: Option.getOrNull(decodeJson(text)) }
  return reply
})

// A Bun server answering with `fetch` on a free port until the scope closes.
export const stubServer = (fetch: (request: Request) => Response | Promise<Response>) =>
  Effect.acquireRelease(
    Effect.sync(() => Bun.serve({ port: 0, fetch })),
    (server) => Effect.promise(() => server.stop(true))
  )
