// The Omarchy widget's settings parsing and PipeWire mic choices (plugin/Model.js), loaded the way QML imports it: a plain script.
import { expect, test } from "bun:test"
import { createContext, runInContext } from "node:vm"
import { Effect, FileSystem, Schema } from "effect"
import { runTest } from "./harness.ts"
import { TestPaths } from "./paths.ts"

interface Node {
  readonly name: string
  readonly description?: string
  readonly nickname?: string
  readonly audio: object | null
  readonly isSink: boolean
  readonly isStream: boolean
}
interface Choice {
  readonly device: string
  readonly name: string
  readonly short: string
}
interface Provider {
  readonly name: string
  readonly label: string
  readonly current: boolean
}
interface Settings {
  readonly provider: string
  readonly providers: ReadonlyArray<Provider>
  readonly mic: string
  readonly switchingTo: { readonly name: string; readonly label: string } | null
  readonly switchError: string
  readonly fallback: string
  readonly gpu: Gpu | null
}
interface Gpu {
  readonly usedMiB: number
  readonly totalMiB: number
}
interface Model {
  normalizeServerUrl(url: string): string
  micChoices(nodes: ReadonlyArray<Node>): ReadonlyArray<Choice>
  selection(mic: string, choices: ReadonlyArray<Choice>, defaultDevice: string): object
  parseSettings(text: string): Settings | null
  currentProvider(providers: ReadonlyArray<Provider>): Provider | null
  gpuSummary(gpu: Gpu | null): { readonly ratio: number; readonly text: string } | null
}

const source = await runTest(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const testPaths = yield* TestPaths
    return yield* fs.readFileString(testPaths.modelJs)
  })
)
const context = {}
createContext(context)
runInContext(source, context)
const model: Model = runInContext("({ normalizeServerUrl, micChoices, selection, parseSettings, currentProvider, gpuSummary })", context)

const WEBCAM = "alsa_input.usb-046d_C922_Pro_Stream_Webcam_AB12-02.analog-stereo"
const AT2040 = "alsa_input.usb-AT_AT2040USB_202011110001-00.mono-fallback"

// The nodes on the rig: two mics, a speaker and a recording stream.
const nodes: ReadonlyArray<Node> = [
  { name: WEBCAM, description: "C922 Pro Stream Webcam Analog Stereo", nickname: "C922 Pro Stream Webcam", audio: {}, isSink: false, isStream: false },
  { name: AT2040, description: "AT2040USB Mono", nickname: "AT2040USB", audio: {}, isSink: false, isStream: false },
  { name: "alsa_output.pci-0000_0c_00.4.analog-stereo", description: "Speakers", audio: {}, isSink: true, isStream: false },
  { name: "pw-record", audio: {}, isSink: false, isStream: true },
]
const choices = model.micChoices(nodes)

// The VM context's objects come from another realm, so they are copied before comparing.
const plain = <T>(value: T): T => structuredClone(value)

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Json))

test("the plugged-in mics are the choices, the speaker and streams are not", () => {
  expect(plain(choices)).toEqual([
    { device: WEBCAM, name: "C922 Pro Stream Webcam Analog Stereo", short: "C922 Pro Stream Webcam" },
    { device: AT2040, name: "AT2040USB Mono", short: "AT2040USB" },
  ])
})

test("the selection is the configured mic, the default source without one, and flagged when unplugged", () => {
  expect(plain(model.selection(AT2040, choices, WEBCAM))).toEqual({
    device: AT2040,
    name: "AT2040USB Mono",
    short: "AT2040USB",
    isDefault: false,
    present: true,
  })
  expect(plain(model.selection("", choices, WEBCAM))).toMatchObject({ device: WEBCAM, short: "C922 Pro Stream Webcam", isDefault: true, present: true })
  expect(plain(model.selection("alsa_input.gone", choices, WEBCAM))).toEqual({
    device: "alsa_input.gone",
    name: "alsa_input.gone",
    short: "alsa_input.gone",
    isDefault: false,
    present: false,
  })
})

test("parseSettings decodes stt-server's /v1/settings response and rejects invalid payloads", () => {
  const parsed = model.parseSettings(
    encodeJson({
      provider: "openrouter",
      providers: [
        { name: "phonon-2.5-en", label: "Phonon-2.5 English (local)", current: false },
        { name: "openrouter", label: "OpenRouter (MAI-Transcribe 2)", current: true },
      ],
      mic: AT2040,
      switchingTo: { name: "qwen3-asr-1.7b", label: "Qwen3-ASR 1.7B (local GPU)" },
      switchError: null,
      fallback: "GPU memory is short",
      gpu: { usedMiB: 4994, totalMiB: 8192 },
    })
  )
  expect(plain(parsed)).toEqual({
    provider: "openrouter",
    providers: [
      { name: "phonon-2.5-en", label: "Phonon-2.5 English (local)", current: false },
      { name: "openrouter", label: "OpenRouter (MAI-Transcribe 2)", current: true },
    ],
    mic: AT2040,
    switchingTo: { name: "qwen3-asr-1.7b", label: "Qwen3-ASR 1.7B (local GPU)" },
    switchError: "",
    fallback: "GPU memory is short",
    gpu: { usedMiB: 4994, totalMiB: 8192 },
  })
  expect(plain(model.currentProvider(parsed?.providers ?? []))).toEqual({
    name: "openrouter",
    label: "OpenRouter (MAI-Transcribe 2)",
    current: true,
  })
  expect(model.parseSettings("")).toBeNull()
  expect(model.parseSettings("{}")).toBeNull()
  expect(model.currentProvider([])).toBeNull()
})

test("the GPU's memory reads as a share and in GiB, and is null while stt-server cannot read it", () => {
  const parsed = model.parseSettings(encodeJson({ providers: [], gpu: { usedMiB: 4994, totalMiB: 8192 } }))
  expect(plain(model.gpuSummary(parsed?.gpu ?? null))).toEqual({ ratio: 4994 / 8192, text: "4.9 / 8.0 GiB (61%)" })
  expect(model.parseSettings(encodeJson({ providers: [], gpu: null }))?.gpu).toBeNull()
  expect(model.gpuSummary(null)).toBeNull()
})

test("normalizeServerUrl trims whitespace and trailing slashes", () => {
  expect(model.normalizeServerUrl("")).toBe("")
  expect(model.normalizeServerUrl("   ")).toBe("")
  expect(model.normalizeServerUrl("http://127.0.0.1:41234///")).toBe("http://127.0.0.1:41234")
  expect(model.normalizeServerUrl(" http://127.0.0.1:9999/ ")).toBe("http://127.0.0.1:9999")
})
