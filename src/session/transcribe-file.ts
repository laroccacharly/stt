import { Array as Arr, Effect, FileSystem, Option, String as Str } from "effect"
import type { JsonStoreError } from "effect-lib/json-store"
import { Ffmpeg, type FfmpegError } from "../audio/ffmpeg.ts"
import { isOwnWav, splitAtPauses, WAV_HEADER_BYTES } from "../audio/pcm.ts"
import type { ProviderName } from "../provider/provider.ts"
import { transcriberFor, type TranscribeError, type Transcriber, type TranscribeServices } from "../provider/transcriber.ts"

// A dictation arrives as the WAV `wav` wrote, so its samples are read as is; anything else goes through ffmpeg.
// Only the header is read first, since a long video can come through here.
const ownWavSamples = Effect.fnUntraced(
  function* (path: string) {
    const fs = yield* FileSystem.FileSystem
    const file = yield* fs.open(path)
    const info = yield* file.stat
    const header = yield* file.readAlloc(WAV_HEADER_BYTES)
    if (Option.isNone(header) || !isOwnWav(header.value, Number(info.size))) {
      return Option.none<Uint8Array>()
    }
    const whole = yield* fs.readFile(path)
    return Option.some(whole.subarray(WAV_HEADER_BYTES))
  },
  Effect.scoped,
  Effect.orElseSucceed(() => Option.none<Uint8Array>())
)

const decode = (path: string) =>
  ownWavSamples(path).pipe(Effect.flatMap(Option.match({ onNone: () => Ffmpeg.use((ffmpeg) => ffmpeg.decodeFile(path)), onSome: Effect.succeed })))

// Files are sent in pieces this long, since the models are built for short dictations.
const PIECE_MS = 30_000

const transcribePieces = (pcm: Uint8Array, transcriber: Transcriber) =>
  Effect.forEach(splitAtPauses(pcm, PIECE_MS), transcriber.transcribe).pipe(
    Effect.map((texts) => Arr.join(Arr.filter(Arr.map(texts, Str.trim), Str.isNonEmpty), " "))
  )

// The transcript of PCM at SAMPLE_RATE, such as a dictation, with `provider`.
export const transcribePcm = Effect.fn("transcribePcm")(function* (
  pcm: Uint8Array,
  provider: ProviderName
): Effect.fn.Return<string, TranscribeError, TranscribeServices> {
  const transcriber = yield* transcriberFor(provider)
  yield* transcriber.prepare
  return yield* transcribePieces(pcm, transcriber)
})

// The transcript of an audio or video file with `provider`, without the microphone, overlay, pasting or history.
export const transcribeFile = Effect.fn("transcribeFile")(function* (
  path: string,
  provider: ProviderName
): Effect.fn.Return<string, TranscribeError | FfmpegError | JsonStoreError, Ffmpeg | TranscribeServices | FileSystem.FileSystem> {
  const transcriber = yield* transcriberFor(provider)
  // Before decoding, so the local model loads meanwhile.
  yield* transcriber.prepare
  const pcm = yield* decode(path)
  return yield* transcribePieces(pcm, transcriber)
})
