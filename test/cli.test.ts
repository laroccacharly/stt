import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { savedDictations } from "./history.ts"
import { CLI, fakeOpenRouter, FIXTURES, Sandbox } from "./sandbox.ts"

const providerLines = async (sandbox: Sandbox) => (await sandbox.stt("provider", "ls")).stdout.trimEnd().split("\n")

test.concurrent("provider set is remembered and listed, and phonon defaults", async () => {
  using sandbox = new Sandbox()
  expect(await providerLines(sandbox)).toEqual([
    "* phonon-2.5-en               Phonon-2.5 English (local)",
    "  fluid-speech-pro            Fluid Speech Pro (local CPU)",
    "  cohere-transcribe-2.0       Cohere Transcribe 2.0 (local GPU)",
    "  cohere-transcribe-2.0-nano  Cohere Transcribe 2.0 Nano (local GPU)",
    "  qwen3-asr-1.7b              Qwen3-ASR 1.7B (local GPU)",
    "  openrouter                  OpenRouter (MAI-Transcribe 2)",
  ])

  const set = await sandbox.stt("provider", "set", "openrouter")

  expect(set.stdout).toBe("Using OpenRouter (MAI-Transcribe 2)\n")
  expect((await providerLines(sandbox))[5]).toStartWith("* openrouter")
  expect(JSON.parse(sandbox.read("config/stt/config.json"))).toEqual({ provider: "openrouter" })
})

test.concurrent("provider ls --json lists the providers for the bar widget, marking the one in use", async () => {
  using sandbox = new Sandbox()
  await sandbox.stt("provider", "set", "openrouter")

  const listed = JSON.parse((await sandbox.stt("provider", "ls", "--json")).stdout)

  expect(listed).toEqual([
    { name: "phonon-2.5-en", label: "Phonon-2.5 English (local)", current: false },
    { name: "fluid-speech-pro", label: "Fluid Speech Pro (local CPU)", current: false },
    { name: "cohere-transcribe-2.0", label: "Cohere Transcribe 2.0 (local GPU)", current: false },
    { name: "cohere-transcribe-2.0-nano", label: "Cohere Transcribe 2.0 Nano (local GPU)", current: false },
    { name: "qwen3-asr-1.7b", label: "Qwen3-ASR 1.7B (local GPU)", current: false },
    { name: "openrouter", label: "OpenRouter (MAI-Transcribe 2)", current: true },
  ])
})

test.concurrent("provider set rejects an unknown provider", async () => {
  using sandbox = new Sandbox()

  const set = await sandbox.stt("provider", "set", "cartesia")

  expect(set.code).not.toBe(0)
  expect(sandbox.read("config/stt/config.json")).toBe("")
})

test.concurrent("choosing phonon downloads the model, then providers only update the shared configuration", async () => {
  using sandbox = new Sandbox()
  expect((await sandbox.stt("provider", "set", "phonon-2.5-en")).code).toBe(0)
  expect(sandbox.read("uv")).toBe(`run --quiet --script ${sandbox.path("cache", "stt", "phonon.py")} --prepare\n`)
  expect((await sandbox.stt("provider", "set", "openrouter")).code).toBe(0)
  expect(sandbox.read("systemctl")).toBe("")
})

test.concurrent("choosing Qwen prepares its model and saves the provider", async () => {
  using sandbox = new Sandbox()
  expect((await sandbox.stt("provider", "set", "qwen3-asr-1.7b")).code).toBe(0)
  expect(sandbox.read("uv")).toBe(`run --quiet --script ${sandbox.path("cache", "stt", "qwen.py")} --prepare\n`)
  expect(JSON.parse(sandbox.read("config/stt/config.json"))).toEqual({ provider: "qwen3-asr-1.7b" })
})

test.concurrent("choosing Fluid Speech Pro or Cohere 2 prepares their models and saves the provider", async () => {
  using sandbox = new Sandbox()
  expect((await sandbox.stt("provider", "set", "fluid-speech-pro")).code).toBe(0)
  expect((await sandbox.stt("provider", "set", "cohere-transcribe-2.0")).code).toBe(0)
  expect((await sandbox.stt("provider", "set", "cohere-transcribe-2.0-nano")).code).toBe(0)
  expect(sandbox.read("uv")).toBe(
    [
      `run --quiet --script ${sandbox.path("cache", "stt", "fluid.py")} --prepare`,
      `run --quiet --script ${sandbox.path("cache", "stt", "cohere.py")} --prepare`,
      `run --quiet --script ${sandbox.path("cache", "stt", "cohere_nano.py")} --prepare`,
    ].join("\n") + "\n"
  )
  expect(existsSync(sandbox.path("cache", "stt", "cohere_v2.py"))).toBe(true)
  expect(JSON.parse(sandbox.read("config/stt/config.json"))).toEqual({ provider: "cohere-transcribe-2.0-nano" })
})

test.concurrent("the mic is set and unset with stt config, and setting the provider keeps it", async () => {
  using sandbox = new Sandbox()
  const config = () => JSON.parse(sandbox.read("config/stt/config.json"))

  expect((await sandbox.stt("config", "set", "mic", "alsa_input.usb-AT_AT2040USB")).code).toBe(0)
  expect(config()).toEqual({ mic: "alsa_input.usb-AT_AT2040USB" })
  expect((await providerLines(sandbox))[0]).toStartWith("* phonon-2.5-en")

  await sandbox.stt("provider", "set", "openrouter")
  expect(config()).toEqual({ mic: "alsa_input.usb-AT_AT2040USB", provider: "openrouter" })

  expect((await sandbox.stt("config", "unset", "mic")).code).toBe(0)
  expect(config()).toEqual({ provider: "openrouter" })
})

test.concurrent("transcribe prints a file's transcript without pasting or saving it", async () => {
  using server = fakeOpenRouter(200, { text: " hello file " })
  using sandbox = new Sandbox({ STT_OPENROUTER_URL: server.url })
  await sandbox.stt("provider", "set", "openrouter")
  await sandbox.startServer()
  const file = sandbox.path("hello.wav")
  Bun.spawnSync(["ffmpeg", "-loglevel", "error", "-f", "s16le", "-ar", "16000", "-ac", "1", "-i", join(FIXTURES, "hello.pcm"), file])

  const transcribed = await sandbox.stt("transcribe", file)

  expect(transcribed.stdout).toBe("hello file\n")
  expect(server.requests).toHaveLength(1)
  expect(Buffer.from(server.requests[0]?.body.input_audio.data ?? "", "base64").length - 44).toBe(readFileSync(join(FIXTURES, "hello.pcm")).length)
  expect(sandbox.read("typed")).toBe("")
  expect(savedDictations(sandbox)).toHaveLength(0)
})

test.concurrent("a history from before the transcription time was recorded is migrated", async () => {
  using sandbox = new Sandbox()
  const path = sandbox.path("data", "stt", "history.sqlite")
  mkdirSync(join(path, ".."), { recursive: true })
  const database = new Database(path)
  database.run(readFileSync(join(import.meta.dir, "..", "migrations", "0001_create_transcriptions.sql"), "utf8"))
  database.run(
    "INSERT INTO transcriptions (provider, model, audio, transcript) VALUES ('onnxbark', 'ConwayResearch/Underdog-Bark-3.0-Clean', x'', 'old words')"
  )
  database.run("PRAGMA user_version = 1")
  database.close()

  const listed = await sandbox.stt("history", "ls")

  expect(listed.stdout).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d {2}onnxbark \(ConwayResearch\/Underdog-Bark-3.0-Clean\) {2}old words\n$/u)
  const migrated = new Database(path, { readonly: true })
  expect(migrated.query("PRAGMA user_version").get()).toEqual({ user_version: 2 })
  expect(migrated.query("SELECT transcription_ms FROM transcriptions").get()).toEqual({ transcription_ms: 0 })
  migrated.close()
})

test.concurrent("install binds End in Hyprland and uninstall removes it", async () => {
  using sandbox = new Sandbox()
  const config = sandbox.path("home", ".config", "hypr", "hyprland.lua")
  writeFileSync(config, `require("hypr.bindings")`)

  expect((await sandbox.stt("install")).code).toBe(0)

  expect(readFileSync(config, "utf8")).toBe(`require("hypr.bindings")\nrequire("hypr.stt")\n`)
  const binding = readFileSync(sandbox.path("home", ".config", "hypr", "stt.lua"), "utf8")
  expect(binding).toMatch(new RegExp(`^o\\.bind\\("END", "Toggle speech to text", "/\\S*/bun ${CLI} toggle"\\)\n$`, "u"))

  expect((await sandbox.stt("uninstall")).code).toBe(0)

  expect(readFileSync(config, "utf8")).toBe(`require("hypr.bindings")\n`)
  expect(existsSync(sandbox.path("home", ".config", "hypr", "stt.lua"))).toBe(false)
})

test.concurrent("manages the API server as a systemd user service", async () => {
  using sandbox = new Sandbox()
  const unit = sandbox.path("config", "systemd", "user", "stt-server.service")

  expect((await sandbox.stt("service", "install")).code).toBe(0)
  expect(readFileSync(unit, "utf8")).toContain(`${CLI} serve`)
  expect(readFileSync(unit, "utf8")).toContain("WantedBy=default.target")
  expect(sandbox.read("systemctl")).toContain("--user enable --now stt-server.service")
  expect((await sandbox.stt("service", "reinstall")).code).toBe(0)
  expect(sandbox.read("systemctl")).toContain("--user restart stt-server.service")
  expect((await sandbox.stt("service", "status")).code).toBe(0)
  expect(sandbox.read("systemctl")).toContain("--user status --no-pager --lines=20 stt-server.service")
  expect((await sandbox.stt("service", "uninstall")).code).toBe(0)
  expect(existsSync(unit)).toBe(false)
  expect(sandbox.read("systemctl")).toContain("--user disable --now stt-server.service")
})
