import { Database } from "bun:sqlite"
import { Effect, FileSystem, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import type { Sandbox } from "./sandbox.ts"

export interface Saved {
  readonly provider: string
  readonly model: string
  readonly transcript: string
  readonly transcriptionMs: number
  // Samples in the decoded FLAC.
  readonly samples: number
}

const Row = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  transcript: Schema.String,
  transcription_ms: Schema.Finite,
  audio: Schema.Uint8Array,
})

const decodeRows = Schema.decodeUnknownSync(Schema.Array(Row))

const decodedSamples = Effect.fn("history.decodedSamples")(function* (flac: Uint8Array) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const decode = ChildProcess.make("ffmpeg", ["-loglevel", "error", "-i", "pipe:0", "-f", "s16le", "pipe:1"], { stdin: Stream.make(flac) })
  const bytes = yield* spawner.spawn(decode).pipe(
    Effect.flatMap((handle) =>
      Stream.runFold(
        handle.stdout,
        () => 0,
        (total, chunk) => total + chunk.length
      )
    ),
    Effect.scoped
  )
  return bytes / 2
})

const readRows = (path: string) =>
  Effect.sync(() => {
    const database = new Database(path, { readonly: true })
    const rows = decodeRows(database.query("SELECT provider, model, transcript, transcription_ms, audio FROM transcriptions ORDER BY id").all())
    database.close()
    return rows
  })

// The dictations saved in the sandbox's history, oldest first.
export const savedDictations = Effect.fn("history.savedDictations")(function* (sandbox: Sandbox) {
  const fs = yield* FileSystem.FileSystem
  const path = sandbox.path("data", "stt", "history.sqlite")
  const exists = yield* fs.exists(path)
  if (!exists) {
    return []
  }
  const rows = yield* readRows(path)
  return yield* Effect.forEach(rows, (row) =>
    decodedSamples(row.audio).pipe(
      Effect.map((samples): Saved => ({ provider: row.provider, model: row.model, transcript: row.transcript, transcriptionMs: row.transcription_ms, samples }))
    )
  )
}, Effect.orDie)
