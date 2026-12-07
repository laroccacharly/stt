import { expect, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Effect, Option } from "effect"
import * as Portless from "effect-lib/portless"
import { SttClient } from "../client/index.ts"
import { startServer } from "../src/server/server.ts"
import { fakeOpenRouter, Sandbox } from "./sandbox.ts"

test("answers a health check and keeps other unknown paths JSON", async () => {
  const server = startServer(
    {
      prepare: Effect.void,
      transcribe: () => Effect.succeed({ model: "test-model", provider: "test-provider", text: "unused" }),
    },
    0
  )
  try {
    const health = await fetch(new URL("/health", server.url))
    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ ok: true })

    const missing = await fetch(new URL("/v1/missing", server.url), { method: "POST" })
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ message: "Not found" })
  } finally {
    await server.stop()
  }
})

test("accepts octet-stream and video bodies for the decoder", async () => {
  const bodies: Array<string> = []
  const server = startServer(
    {
      prepare: Effect.void,
      transcribe: (path) =>
        Effect.promise(async () => {
          bodies.push(await Bun.file(path).text())
          return { model: "test-model", provider: "test-provider", text: "unused" }
        }),
    },
    0
  )
  try {
    for (const contentType of ["application/octet-stream", "video/mp4"]) {
      const response = await fetch(new URL("/v1/transcribe", server.url), { body: "bytes", headers: { "content-type": contentType }, method: "POST" })
      expect(response.status).toBe(200)
    }
    expect(bodies).toEqual(["bytes", "bytes"])
  } finally {
    await server.stop()
  }
})

test("client prepares, then sends browser audio through the server and transcription pipeline", async () => {
  using upstream = fakeOpenRouter(200, { text: "browser speech" })
  using sandbox = new Sandbox({ STT_OPENROUTER_URL: upstream.url })
  await sandbox.stt("provider", "set", "openrouter")
  // Runs the actual CLI in its isolated environment, so its config and credentials are used.
  const url = await sandbox.startServer()
  const client = SttClient.layer(url)

  await Effect.runPromise(
    Effect.gen(function* () {
      const stt = yield* SttClient
      yield* stt.prepare
    }).pipe(Effect.provide(client))
  )
  expect(upstream.requests).toHaveLength(0)

  const encoded = Bun.spawnSync([
    "ffmpeg",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=0.1",
    "-c:a",
    "libopus",
    "-f",
    "webm",
    "pipe:1",
  ])
  expect(encoded.exitCode).toBe(0)
  const data = Uint8Array.from(encoded.stdout).buffer
  const transcript = await Effect.runPromise(
    Effect.gen(function* () {
      const stt = yield* SttClient
      return yield* stt.transcribeDetailed({ data, contentType: "audio/webm" })
    }).pipe(Effect.provide(client))
  )
  expect(transcript).toEqual({ model: "microsoft/mai-transcribe-2", provider: "openrouter", text: "browser speech" })
  expect(upstream.requests).toHaveLength(1)
  expect(upstream.requests[0]?.body.input_audio.format).toBe("wav")
})

test("uploads longer than a short recording reach the decoder", async () => {
  using upstream = fakeOpenRouter(200, { text: "unused" })
  using sandbox = new Sandbox({ STT_OPENROUTER_URL: upstream.url })
  await sandbox.stt("provider", "set", "openrouter")
  const url = await sandbox.startServer()

  // 26 MB of noise is not decodable audio, but it must fail in ffmpeg rather than be rejected for its size.
  const response = await fetch(`${url}/v1/transcribe`, {
    body: new Uint8Array(26 * 1024 * 1024),
    headers: { "content-type": "audio/webm" },
    method: "POST",
  })

  expect(response.status).toBe(502)
  expect(await response.json()).toMatchObject({ message: expect.any(String) })
})

test("a model an earlier server left behind is stopped when OpenRouter is used", async () => {
  using upstream = fakeOpenRouter(200, { text: "remote" })
  using sandbox = new Sandbox({ STT_OPENROUTER_URL: upstream.url })
  await sandbox.stt("provider", "set", "openrouter")
  // A detached process, like the one uv runs, recorded the way a killed server leaves it.
  const model = Bun.spawn(["sleep", "60"], { detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" })
  // The server that started it is gone, as after a SIGKILL.
  writeFileSync(join(sandbox.path("runtime", "stt"), "phonon.pid"), JSON.stringify({ model: model.pid, server: 2_147_483_647 }))
  const url = await sandbox.startServer()
  try {
    const file = sandbox.path("hello.wav")
    Bun.spawnSync(["ffmpeg", "-loglevel", "error", "-f", "s16le", "-ar", "16000", "-ac", "1", "-i", join(import.meta.dir, "fixtures", "hello.pcm"), file])
    const response = await fetch(`${url}/v1/transcribe`, {
      body: new Uint8Array(await Bun.file(file).arrayBuffer()),
      headers: { "content-type": "audio/wav" },
      method: "POST",
    })
    expect(await response.json()).toMatchObject({ text: "remote" })
    expect(await Promise.race([model.exited.then(() => true), Bun.sleep(3_000).then(() => false)])).toBe(true)
  } finally {
    model.kill()
  }
})

test("a client leaves a model another server owns alone", async () => {
  using upstream = fakeOpenRouter(200, { text: "remote" })
  using sandbox = new Sandbox({ STT_OPENROUTER_URL: upstream.url })
  await sandbox.stt("provider", "set", "openrouter")
  const spawn = (args: string[]) => Bun.spawn(args, { detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" })
  const model = spawn(["sleep", "60"])
  const owner = spawn(["sleep", "60"])
  const pidFile = join(sandbox.path("runtime", "stt"), "phonon.pid")
  writeFileSync(pidFile, JSON.stringify({ model: model.pid, server: owner.pid }))
  await sandbox.startServer()
  try {
    const file = sandbox.path("hello.wav")
    Bun.spawnSync(["ffmpeg", "-loglevel", "error", "-f", "s16le", "-ar", "16000", "-ac", "1", "-i", join(import.meta.dir, "fixtures", "hello.pcm"), file])
    // Both the server and this client's own exit run the model's cleanup; neither may touch the owner's model.
    expect((await sandbox.stt("transcribe", file)).stdout.trim()).toBe("remote")
    expect(existsSync(pidFile)).toBe(true)
    expect(model.exitCode).toBeNull()
  } finally {
    model.kill()
    owner.kill()
  }
})

test("preparing another provider releases the previous local model", async () => {
  using sandbox = new Sandbox()
  const config = sandbox.path("config", "stt", "config.json")
  await sandbox.stt("provider", "set", "qwen3-asr-1.7b")
  const model = Bun.spawn(["sleep", "60"], { detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" })
  const listener = Bun.listen({ unix: sandbox.path("runtime", "stt", "qwen.sock"), socket: { data() {} } })
  writeFileSync(sandbox.path("runtime", "stt", "qwen.pid"), JSON.stringify({ model: model.pid, server: 2_147_483_647 }))
  const url = await sandbox.startServer()
  try {
    expect((await fetch(`${url}/v1/prepare`, { method: "POST" })).status).toBe(200)
    writeFileSync(config, JSON.stringify({ provider: "phonon-2.5-en" }))
    expect((await fetch(`${url}/v1/prepare`, { method: "POST" })).status).toBe(200)
    expect(await Promise.race([model.exited.then(() => true), Bun.sleep(3_000).then(() => false)])).toBe(true)
  } finally {
    listener.stop(true)
    model.kill()
  }
})

test("an adopted model is owned by the adopting server", async () => {
  using sandbox = new Sandbox()
  // A model an earlier server left behind: listening on the socket, owned by a server that is gone.
  const model = Bun.spawn(["sleep", "60"], { detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" })
  const listener = Bun.listen({ unix: sandbox.path("runtime", "stt", "phonon.sock"), socket: { data() {} } })
  const pidFile = sandbox.path("runtime", "stt", "phonon.pid")
  const ownerOf = () => JSON.parse(readFileSync(pidFile, "utf8")) as { server: number }
  writeFileSync(pidFile, JSON.stringify({ model: model.pid, server: 2_147_483_647 }))
  const url = await sandbox.startServer()
  try {
    expect((await fetch(`${url}/v1/prepare`, { method: "POST" })).status).toBe(200)
    expect(ownerOf().server).not.toBe(2_147_483_647)
    // A command that only builds the layer and exits must leave the server's model alone.
    expect((await sandbox.stt("provider", "ls")).code).toBe(0)
    expect(model.exitCode).toBeNull()
    expect(ownerOf().server).not.toBe(2_147_483_647)
  } finally {
    listener.stop(true)
    model.kill()
  }
})

test("settings HTTP API lists and switches provider and mic, stops old local models, and rejects cross-origin/non-loopback requests", async () => {
  using sandbox = new Sandbox()
  const url = await sandbox.startServer()

  const initial = await fetch(`${url}/v1/settings`)
  expect(initial.status).toBe(200)
  expect(await initial.json()).toMatchObject({
    provider: "phonon-2.5-en",
    mic: "",
    switchingTo: null,
    switchError: null,
  })

  // Switching the mic persists to config.json and can be cleared back to default.
  const setMic = await fetch(`${url}/v1/settings/mic`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mic: "alsa_input.usb-AT2040" }),
  })
  expect(setMic.status).toBe(200)
  expect(await setMic.json()).toMatchObject({ mic: "alsa_input.usb-AT2040" })
  expect(JSON.parse(sandbox.read("config/stt/config.json"))).toMatchObject({ mic: "alsa_input.usb-AT2040" })

  const clearMic = await fetch(`${url}/v1/settings/mic`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mic: "" }),
  })
  expect(clearMic.status).toBe(200)
  expect(await clearMic.json()).toMatchObject({ mic: "" })
  expect(JSON.parse(sandbox.read("config/stt/config.json"))).toEqual({})

  // Switching the provider prepares a local model, persists config.json, and stops previously running local models.
  const setQwen = await fetch(`${url}/v1/settings/provider`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "qwen3-asr-1.7b" }),
  })
  expect(setQwen.status).toBe(200)
  expect(await setQwen.json()).toMatchObject({ provider: "qwen3-asr-1.7b", switchingTo: null, switchError: null })
  expect(sandbox.read("uv")).toContain("qwen.py --prepare")

  // The CLI uses the running server for `stt provider ls` and `stt provider set`.
  const cliSet = await sandbox.stt("provider", "set", "openrouter")
  expect(cliSet.code).toBe(0)
  expect(cliSet.stdout).toBe("Using OpenRouter (MAI-Transcribe 2)\n")
  const afterCli = await (await fetch(`${url}/v1/settings`)).json()
  expect(afterCli).toMatchObject({ provider: "openrouter" })

  // Invalid provider returns 400.
  const invalid = await fetch(`${url}/v1/settings/provider`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "not-a-provider" }),
  })
  expect(invalid.status).toBe(400)

  // Cross-origin and non-loopback Host requests are rejected with 403.
  const crossOrigin = await fetch(`${url}/v1/settings/mic`, {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ mic: "bad" }),
  })
  expect(crossOrigin.status).toBe(403)

  const rebind = await fetch(`${url}/v1/settings`, {
    headers: { host: "evil.example:4318" },
  })
  expect(rebind.status).toBe(403)

  // The server binds an ephemeral port, registers in the sandbox's portless registry and stt.url, and unregisters on exit.
  const lookup = Effect.flatMap(Effect.service(Portless.Registry), (registry) => registry.lookup("stt")).pipe(
    Effect.provide(Portless.registryLayer({ stateHome: sandbox.path("state"), runtimeDir: sandbox.path("runtime") }))
  )
  expect(Number(new URL(url).port)).toBeGreaterThan(0)
  expect(await Effect.runPromise(lookup)).toEqual(Option.some(url))
  await sandbox.stopServer()
  expect(await Effect.runPromise(lookup)).toEqual(Option.none())
  expect(existsSync(sandbox.path("runtime", "stt.url"))).toBe(false)
})
