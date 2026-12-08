import { expect, test } from "bun:test"
import { createServer } from "node:net"
import { Array as Arr, Effect, Result, Schema, String as Str } from "effect"
import { Base64 } from "effect/encoding"
import { request, runTest, stubServer } from "./harness.ts"
import { savedDictations } from "./history.ts"
import { fakeOpenRouter, KEY, makeSandbox } from "./sandbox.ts"

// A sandbox whose server transcribes with a fake OpenRouter answering `status` and `reply`.
const openRouterSandbox = Effect.fn("dictation.test.openRouterSandbox")(function* (status: number, reply: object) {
  const server = yield* fakeOpenRouter(status, reply)
  const sandbox = yield* makeSandbox({ STT_OPENROUTER_URL: server.url })
  yield* sandbox.sttOk("provider", "set", "openrouter")
  yield* sandbox.startServer
  return { sandbox, server }
})

test.concurrent("toggle records, transcribes with OpenRouter, pastes and saves the dictation", () =>
  runTest(
    Effect.gen(function* () {
      const { sandbox, server } = yield* openRouterSandbox(200, { text: " hello world " })

      yield* sandbox.dictate()

      const typed = yield* sandbox.read("typed")
      expect(typed).toBe("hello world|")
      expect(server.requests).toHaveLength(1)
      const [sent] = server.requests
      expect(sent?.path).toBe("/api/v1/audio/transcriptions")
      expect(sent?.headers.get("authorization")).toBe(`Bearer ${KEY}`)
      expect(sent?.headers.get("x-openrouter-title")).toBe("stt")
      expect(sent?.body.model).toBe("microsoft/mai-transcribe-2")
      expect(sent?.body.input_audio.format).toBe("wav")
      const audio = Result.getOrThrow(Base64.decode(sent?.body.input_audio.data ?? ""))
      expect(new TextDecoder().decode(audio.subarray(0, 4))).toBe("RIFF")
      const [saved] = yield* savedDictations(sandbox)
      expect(saved).toMatchObject({ provider: "openrouter", model: "microsoft/mai-transcribe-2", transcript: "hello world" })
      expect(saved?.samples).toBe((audio.length - 44) / 2)
      const notified = yield* sandbox.read("notified")
      expect(notified).toBe("")
    })
  ))

test.concurrent("an OpenRouter error is notified and nothing is pasted", () =>
  runTest(
    Effect.gen(function* () {
      const { sandbox } = yield* openRouterSandbox(401, { error: { message: "No auth credentials found" } })

      yield* sandbox.dictate()

      const notified = yield* sandbox.read("notified")
      expect(notified).toContain("STT error: OpenRouter answered 401: No auth credentials found")
      const typed = yield* sandbox.read("typed")
      expect(typed).toBe("")
      const saved = yield* savedDictations(sandbox)
      expect(saved).toHaveLength(0)
    })
  ))

test.concurrent("silence pastes nothing but is still saved", () =>
  runTest(
    Effect.gen(function* () {
      const { sandbox } = yield* openRouterSandbox(200, { text: "" })

      yield* sandbox.dictate()

      const typed = yield* sandbox.read("typed")
      expect(typed).toBe("")
      const history = yield* sandbox.stt("history", "ls")
      expect(history.stdout).toContain("openrouter (microsoft/mai-transcribe-2)  (no speech)")
    })
  ))

test.concurrent("dictation records from the configured mic, read when it starts", () =>
  runTest(
    Effect.gen(function* () {
      const { sandbox } = yield* openRouterSandbox(200, { text: "hello" })
      const recorded = sandbox.path("pw-record-args")
      yield* sandbox.script("pw-record", `echo "$*" >> "${recorded}"; exec cat /dev/zero`)

      yield* sandbox.dictate(100)
      yield* sandbox.sttOk("config", "set", "mic", "alsa_input.usb-AT_AT2040USB")
      yield* sandbox.dictate(100)

      const args = yield* sandbox.read("pw-record-args")
      const [first, second] = Str.split(Str.trimEnd(args), "\n")
      expect(first).not.toContain("--target")
      expect(second).toContain("--target alsa_input.usb-AT_AT2040USB -")
    })
  ))

test.concurrent("the microphone dying is notified", () =>
  runTest(
    Effect.gen(function* () {
      const { sandbox } = yield* openRouterSandbox(200, { text: "unused" })
      yield* sandbox.script("pw-record", String.raw`printf '\x00\x10%.0s' $(seq 1600)`)

      yield* sandbox.sttOk("toggle")
      yield* sandbox.dictationDone

      const notified = yield* sandbox.read("notified")
      expect(notified).toContain("STT error: Microphone stopped unexpectedly (pw-record exited)")
    })
  ))

test.concurrent("a paste failure is notified and the dictation still saved", () =>
  runTest(
    Effect.gen(function* () {
      const { sandbox } = yield* openRouterSandbox(200, { text: "hello" })
      yield* sandbox.script("wtype", "echo 'Compositor does not support the virtual keyboard protocol' >&2; exit 1")

      yield* sandbox.dictate()

      const notified = yield* sandbox.read("notified")
      expect(notified).toContain("STT typing failed: Compositor does not support the virtual keyboard protocol")
      const saved = yield* savedDictations(sandbox)
      expect(Arr.map(saved, (dictation) => dictation.transcript)).toEqual(["hello"])
    })
  ))

test.concurrent("stt transcribe sends the file's real MIME type", () =>
  runTest(
    Effect.gen(function* () {
      const contentTypes: Array<string | null> = []
      const server = yield* stubServer((incoming) =>
        incoming.arrayBuffer().then(() => {
          contentTypes.push(incoming.headers.get("content-type"))
          return Response.json({ text: "file words" })
        })
      )
      const sandbox = yield* makeSandbox({ STT_SERVER_URL: server.url.origin })
      yield* sandbox.write("sample.wav", "not really audio")

      const transcribed = yield* sandbox.stt("transcribe", sandbox.path("sample.wav"))

      expect(transcribed.code).toBe(0)
      expect(transcribed.stdout).toBe("file words\n")
      expect(contentTypes).toEqual(["audio/x-wav"])
    })
  ))

test.concurrent("toggle without the server notifies how to start it", () =>
  runTest(
    Effect.gen(function* () {
      const sandbox = yield* makeSandbox()

      const toggled = yield* sandbox.stt("toggle")

      expect(toggled.code).toBe(1)
      const notified = yield* sandbox.read("notified")
      expect(notified).toBe("STT error: stt-server is not running; start it with `stt service install`\n")
    })
  ))

test.concurrent("End while transcribing does nothing, and the next press starts a new dictation", () =>
  runTest(
    Effect.gen(function* () {
      const { sandbox, server } = yield* openRouterSandbox(200, { text: "again" })
      // A slow paste keeps the dictation busy when End is pressed again.
      yield* sandbox.script("wtype", `sleep 0.5; cat "$STT_TYPED.clipboard" >> "$STT_TYPED"; printf '|' >> "$STT_TYPED"`)

      yield* sandbox.sttOk("toggle")
      const recording = yield* sandbox.dictationState
      expect(recording).toBe("recording")
      yield* Effect.sleep("300 millis")
      yield* sandbox.sttOk("toggle")
      yield* sandbox.sttOk("toggle")
      const transcribing = yield* sandbox.dictationState
      expect(transcribing).toBe("transcribing")
      yield* sandbox.dictationDone
      yield* sandbox.dictate()

      const typed = yield* sandbox.read("typed")
      expect(typed).toBe("again|again|")
      expect(server.requests).toHaveLength(2)
    })
  ))

test.concurrent("cancel drops the recording without transcribing, pasting or saving it", () =>
  runTest(
    Effect.gen(function* () {
      const { sandbox, server } = yield* openRouterSandbox(200, { text: "unwanted" })

      yield* sandbox.sttOk("toggle")
      yield* Effect.sleep("300 millis")
      const cancelled = yield* request(new URL("/v1/dictation/cancel", sandbox.serverUrl()).href, { method: "POST" })

      expect(cancelled.body).toEqual({ state: "idle" })
      expect(server.requests).toHaveLength(0)
      const typed = yield* sandbox.read("typed")
      expect(typed).toBe("")
      const saved = yield* savedDictations(sandbox)
      expect(saved).toHaveLength(0)
      const notified = yield* sandbox.read("notified")
      expect(notified).toBe("")
    })
  ))

test.concurrent("a web page cannot toggle or cancel the dictation", () =>
  runTest(
    Effect.gen(function* () {
      const { sandbox } = yield* openRouterSandbox(200, { text: "unwanted" })

      for (const path of ["/v1/dictation/toggle", "/v1/dictation/cancel"]) {
        const reply = yield* request(new URL(path, sandbox.serverUrl()).href, {
          method: "POST",
          headers: { origin: "https://evil.example" },
          bytes: { data: new TextEncoder().encode("{}"), contentType: "text/plain" },
        })
        expect(reply.status).toBe(403)
      }
      const state = yield* sandbox.dictationState
      expect(state).toBe("idle")
    })
  ))

const encodeReply = Schema.encodeSync(Schema.fromJsonString(Schema.Json))

// A fake phonon server on the socket stt expects, speaking python/serve.py's protocol, until the scope closes.
const fakePhonon = (path: string, reply: Schema.Json) => {
  const received: number[] = []
  return Effect.acquireRelease(
    Effect.sync(() =>
      createServer({ allowHalfOpen: true }, (socket) => {
        let bytes = 0
        socket.on("data", (data) => {
          bytes += data.length
        })
        socket.on("end", () => {
          if (bytes === 0) {
            return socket.end()
          }
          received.push(bytes)
          socket.end(`${encodeReply(reply)}\n`)
        })
      }).listen(path)
    ),
    (server) => Effect.sync(() => server.close())
  ).pipe(Effect.as({ received }))
}

test.concurrent("phonon transcribes through its socket without touching systemd when it is serving", () =>
  runTest(
    Effect.gen(function* () {
      const sandbox = yield* makeSandbox()
      const phonon = yield* fakePhonon(sandbox.path("runtime", "stt", "phonon.sock"), { text: " local words " })
      yield* sandbox.startServer

      yield* sandbox.dictate()

      const typed = yield* sandbox.read("typed")
      expect(typed).toBe("local words|")
      const [saved] = yield* savedDictations(sandbox)
      expect(saved).toMatchObject({ provider: "phonon-2.5-en", model: "FermionResearch/Phonon-2.5-English", transcript: "local words" })
      expect(phonon.received).toEqual([(saved?.samples ?? 0) * 2])
      const systemctl = yield* sandbox.read("systemctl")
      expect(systemctl).toBe("")
    })
  ))

test.concurrent("a phonon error is notified", () =>
  runTest(
    Effect.gen(function* () {
      const sandbox = yield* makeSandbox()
      yield* fakePhonon(sandbox.path("runtime", "stt", "phonon.sock"), { error: "ValueError: bad audio" })
      yield* sandbox.startServer

      yield* sandbox.dictate()

      const notified = yield* sandbox.read("notified")
      expect(notified).toContain("STT error: Phonon: ValueError: bad audio")
    })
  ))
