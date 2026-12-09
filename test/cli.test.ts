import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { Array as Arr, Effect, FileSystem, Path, Result, String as Str } from "effect"
import { Base64 } from "effect/encoding"
import { runTest } from "./harness.ts"
import { savedDictations } from "./history.ts"
import { TestPaths } from "./paths.ts"
import { fakeOpenRouter, makeSandbox, type Sandbox } from "./sandbox.ts"

const providerLines = (sandbox: Sandbox) => sandbox.stt("provider", "ls").pipe(Effect.map((run) => Str.split(Str.trimEnd(run.stdout), "\n")))

test.concurrent("provider set is remembered and listed, and phonon defaults", () =>
  runTest(
    Effect.gen(function* () {
      const sandbox = yield* makeSandbox()
      const before = yield* providerLines(sandbox)
      expect(before).toEqual([
        "* phonon-2.5-en               Phonon-2.5 English (local)",
        "  fluid-speech-pro            Fluid Speech Pro (local CPU)",
        "  cohere-transcribe-2.0       Cohere Transcribe 2.0 (local GPU)",
        "  cohere-transcribe-2.0-nano  Cohere Transcribe 2.0 Nano (local GPU)",
        "  qwen3-asr-1.7b              Qwen3-ASR 1.7B (local GPU)",
        "  openrouter                  OpenRouter (MAI-Transcribe 2)",
      ])

      const set = yield* sandbox.stt("provider", "set", "openrouter")

      expect(set.stdout).toBe("Using OpenRouter (MAI-Transcribe 2)\n")
      const after = yield* providerLines(sandbox)
      expect(after[5]).toStartWith("* openrouter")
      const config = yield* sandbox.readJson("config/stt/config.json")
      expect(config).toEqual({ provider: "openrouter" })
    })
  ))

test.concurrent("provider ls --json lists the providers for the bar widget, marking the one in use", () =>
  runTest(
    Effect.gen(function* () {
      const sandbox = yield* makeSandbox()
      yield* sandbox.sttOk("provider", "set", "openrouter")
      const listed = yield* sandbox.sttOk("provider", "ls", "--json")
      yield* sandbox.write("providers.json", listed.stdout)

      const providers = yield* sandbox.readJson("providers.json")
      expect(providers).toEqual([
        { name: "phonon-2.5-en", label: "Phonon-2.5 English (local)", current: false },
        { name: "fluid-speech-pro", label: "Fluid Speech Pro (local CPU)", current: false },
        { name: "cohere-transcribe-2.0", label: "Cohere Transcribe 2.0 (local GPU)", current: false },
        { name: "cohere-transcribe-2.0-nano", label: "Cohere Transcribe 2.0 Nano (local GPU)", current: false },
        { name: "qwen3-asr-1.7b", label: "Qwen3-ASR 1.7B (local GPU)", current: false },
        { name: "openrouter", label: "OpenRouter (MAI-Transcribe 2)", current: true },
      ])
    })
  ))

test.concurrent("provider set rejects an unknown provider", () =>
  runTest(
    Effect.gen(function* () {
      const sandbox = yield* makeSandbox()

      const set = yield* sandbox.stt("provider", "set", "cartesia")

      expect(set.code).not.toBe(0)
      const config = yield* sandbox.read("config/stt/config.json")
      expect(config).toBe("")
    })
  ))

test.concurrent("choosing phonon downloads the model, then providers only update the shared configuration", () =>
  runTest(
    Effect.gen(function* () {
      const sandbox = yield* makeSandbox()
      yield* sandbox.sttOk("provider", "set", "phonon-2.5-en")
      const uv = yield* sandbox.read("uv")
      expect(uv).toBe(`run --quiet --script ${sandbox.path("cache", "stt", "phonon.py")} --prepare\n`)
      yield* sandbox.sttOk("provider", "set", "openrouter")
      const systemctl = yield* sandbox.read("systemctl")
      expect(systemctl).toBe("")
    })
  ))

test.concurrent("choosing Qwen prepares its model and saves the provider", () =>
  runTest(
    Effect.gen(function* () {
      const sandbox = yield* makeSandbox()
      yield* sandbox.sttOk("provider", "set", "qwen3-asr-1.7b")
      const uv = yield* sandbox.read("uv")
      expect(uv).toBe(`run --quiet --script ${sandbox.path("cache", "stt", "qwen.py")} --prepare\n`)
      const config = yield* sandbox.readJson("config/stt/config.json")
      expect(config).toEqual({ provider: "qwen3-asr-1.7b" })
    })
  ))

test.concurrent("choosing Fluid Speech Pro or Cohere 2 prepares their models and saves the provider", () =>
  runTest(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const sandbox = yield* makeSandbox()
      yield* sandbox.sttOk("provider", "set", "fluid-speech-pro")
      yield* sandbox.sttOk("provider", "set", "cohere-transcribe-2.0")
      yield* sandbox.sttOk("provider", "set", "cohere-transcribe-2.0-nano")

      const uv = yield* sandbox.read("uv")
      const prepared = Arr.map(
        ["fluid.py", "cohere.py", "cohere_nano.py"],
        (script) => `run --quiet --script ${sandbox.path("cache", "stt", script)} --prepare\n`
      )
      expect(uv).toBe(Arr.join(prepared, ""))
      const copied = yield* fs.exists(sandbox.path("cache", "stt", "cohere_v2.py"))
      expect(copied).toBe(true)
      const config = yield* sandbox.readJson("config/stt/config.json")
      expect(config).toEqual({ provider: "cohere-transcribe-2.0-nano" })
    })
  ))

test.concurrent("the mic is set and unset with stt config, and setting the provider keeps it", () =>
  runTest(
    Effect.gen(function* () {
      const sandbox = yield* makeSandbox()
      const config = sandbox.readJson("config/stt/config.json")

      yield* sandbox.sttOk("config", "set", "mic", "alsa_input.usb-AT_AT2040USB")
      const withMic = yield* config
      expect(withMic).toEqual({ mic: "alsa_input.usb-AT_AT2040USB" })
      const lines = yield* providerLines(sandbox)
      expect(lines[0]).toStartWith("* phonon-2.5-en")

      yield* sandbox.sttOk("provider", "set", "openrouter")
      const withProvider = yield* config
      expect(withProvider).toEqual({ mic: "alsa_input.usb-AT_AT2040USB", provider: "openrouter" })

      yield* sandbox.sttOk("config", "unset", "mic")
      const withoutMic = yield* config
      expect(withoutMic).toEqual({ provider: "openrouter" })
    })
  ))

test.concurrent("transcribe prints a file's transcript without pasting or saving it", () =>
  runTest(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const server = yield* fakeOpenRouter(200, { text: " hello file " })
      const sandbox = yield* makeSandbox({ STT_OPENROUTER_URL: server.url })
      yield* sandbox.sttOk("provider", "set", "openrouter")
      yield* sandbox.startServer
      const file = yield* sandbox.fixtureWav("hello.pcm")

      const transcribed = yield* sandbox.stt("transcribe", file)

      expect(transcribed.stdout).toBe("hello file\n")
      expect(server.requests).toHaveLength(1)
      const audio = Result.getOrThrow(Base64.decode(server.requests[0]?.body.input_audio.data ?? ""))
      const testPaths = yield* TestPaths
      const pcm = yield* fs.readFile(testPaths.fixture("hello.pcm"))
      expect(audio.length - 44).toBe(pcm.length)
      const typed = yield* sandbox.read("typed")
      expect(typed).toBe("")
      const saved = yield* savedDictations(sandbox)
      expect(saved).toHaveLength(0)
    })
  ))

// A history written before transcription_ms existed: the first migration only, at user_version 1.
const oldHistory = Effect.fn("cli.test.oldHistory")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  const testPaths = yield* TestPaths
  yield* fs.makeDirectory(paths.dirname(path), { recursive: true })
  const createTable = yield* fs.readFileString(paths.join(testPaths.migrations, "0001_create_transcriptions.sql"))
  const database = new Database(path)
  database.run(createTable)
  database.run(
    "INSERT INTO transcriptions (provider, model, audio, transcript) VALUES ('onnxbark', 'ConwayResearch/Underdog-Bark-3.0-Clean', x'', 'old words')"
  )
  database.run("PRAGMA user_version = 1")
  database.close()
})

test.concurrent("a history from before the transcription time was recorded is migrated", () =>
  runTest(
    Effect.gen(function* () {
      const sandbox = yield* makeSandbox()
      const path = sandbox.path("data", "stt", "history.sqlite")
      yield* oldHistory(path)

      const listed = yield* sandbox.stt("history", "ls")

      expect(listed.stdout).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d {2}onnxbark \(ConwayResearch\/Underdog-Bark-3.0-Clean\) {2}old words\n$/u)
      const migrated = new Database(path, { readonly: true })
      expect(migrated.query("PRAGMA user_version").get()).toEqual({ user_version: 2 })
      expect(migrated.query("SELECT transcription_ms FROM transcriptions").get()).toEqual({ transcription_ms: 0 })
      migrated.close()
    })
  ))

test.concurrent("install binds End in Hyprland and uninstall removes it", () =>
  runTest(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const sandbox = yield* makeSandbox()
      const config = sandbox.read("home/.config/hypr/hyprland.lua")
      yield* sandbox.write("home/.config/hypr/hyprland.lua", `require("hypr.bindings")`)

      yield* sandbox.sttOk("install")

      const required = yield* config
      expect(required).toBe(`require("hypr.bindings")\nrequire("hypr.stt")\n`)
      const binding = yield* sandbox.read("home/.config/hypr/stt.lua")
      const testPaths = yield* TestPaths
      expect(binding).toMatch(new RegExp(`^o\\.bind\\("END", "Toggle speech to text", "/\\S*/bun ${testPaths.cli} toggle"\\)\n$`, "u"))

      yield* sandbox.sttOk("uninstall")

      const restored = yield* config
      expect(restored).toBe(`require("hypr.bindings")\n`)
      const bindingKept = yield* fs.exists(sandbox.path("home", ".config", "hypr", "stt.lua"))
      expect(bindingKept).toBe(false)
    })
  ))

test.concurrent("manages the API server as a systemd user service", () =>
  runTest(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const sandbox = yield* makeSandbox()
      const unitPath = "config/systemd/user/stt-server.service"
      const systemctl = sandbox.read("systemctl")

      yield* sandbox.sttOk("service", "install")
      const unit = yield* sandbox.read(unitPath)
      const testPaths = yield* TestPaths
      expect(unit).toContain(`${testPaths.cli} service run`)
      expect(unit).toContain("WantedBy=default.target")
      const installed = yield* systemctl
      expect(installed).toContain("--user enable --now stt-server.service")

      yield* sandbox.sttOk("service", "reinstall")
      const reinstalled = yield* systemctl
      expect(reinstalled).toContain("--user restart stt-server.service")

      yield* sandbox.sttOk("service", "status")
      const status = yield* systemctl
      expect(status).toContain("--user status --no-pager --lines=20 stt-server.service")

      yield* sandbox.sttOk("service", "uninstall")
      const unitKept = yield* fs.exists(sandbox.path(unitPath))
      expect(unitKept).toBe(false)
      const uninstalled = yield* systemctl
      expect(uninstalled).toContain("--user disable --now stt-server.service")
    })
  ))
