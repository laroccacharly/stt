import { Array as Arr, Context, Duration, Effect, Layer, Option, Schema, Stream, String as Str } from "effect"
import { ChildProcess, ChildProcessSpawner, CommandLine } from "effect/process"
import { READ_TIMEOUT } from "./constants.ts"
import { type GpuReadError, GpuUsageParseError, NvidiaSmiFailedError, NvidiaSmiMissingError, NvidiaSmiTimeoutError } from "./errors.ts"
import type { GpuUsage } from "./pressure.ts"

const NVIDIA_SMI = ["nvidia-smi", "--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"] as const

// Escaped and in quotes, so empty or multi-line output shows as such.
const quoted = Schema.encodeSync(Schema.fromJsonString(Schema.String))

const UsageLine = Schema.Tuple([Schema.FiniteFromString, Schema.FiniteFromString])

// The first GPU's line of nvidia-smi's CSV, such as "7512, 8192".
export const parseNvidiaSmi = (output: string): Effect.Effect<GpuUsage, GpuUsageParseError> => {
  const line = Arr.findFirst(Str.split(output, "\n"), (row) => Str.isNonEmpty(Str.trim(row)))
  const fields = Option.map(line, (row) => Arr.map(Str.split(row, ","), Str.trim))
  return Option.match(Option.flatMap(fields, Schema.decodeUnknownOption(UsageLine)), {
    onNone: () => Effect.fail(new GpuUsageParseError({ message: `nvidia-smi printed no memory usage: ${quoted(output)}` })),
    onSome: ([usedMiB, totalMiB]) => Effect.succeed({ usedMiB, totalMiB }),
  })
}

// Reads the GPU's memory once; the server polls it through GpuMemory.
export class GpuReader extends Context.Service<GpuReader, { readonly read: Effect.Effect<GpuUsage, GpuReadError> }>()("stt/gpu/reader/GpuReader") {
  static readonly layer = Layer.effect(
    GpuReader,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const [bin, ...args] = NVIDIA_SMI
      const command = ChildProcess.make(bin, args, { stdin: "ignore", stdout: "pipe", stderr: "pipe", forceKillAfter: Duration.seconds(1) })
      const display = CommandLine.display(NVIDIA_SMI)

      const run = Effect.gen(function* () {
        const handle = yield* spawner.spawn(command)
        return yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode], {
          concurrency: "unbounded",
        })
      }).pipe(
        Effect.scoped,
        Effect.mapError((cause) => new NvidiaSmiMissingError({ message: `could not run ${display}; is an NVIDIA driver installed? (${cause.message})` }))
      )

      const read = Effect.gen(function* () {
        const [stdout, stderr, code] = yield* run
        if (code !== 0) {
          return yield* new NvidiaSmiFailedError({ message: `${display} exited with ${code}: ${Str.trim(stderr)}` })
        }
        return yield* parseNvidiaSmi(stdout)
      }).pipe(
        Effect.timeoutOrElse({
          duration: READ_TIMEOUT,
          orElse: () => Effect.fail(new NvidiaSmiTimeoutError({ message: `${display} did not answer in ${Duration.format(READ_TIMEOUT)}` })),
        })
      )
      return GpuReader.of({ read })
    })
  )
}
