import { Effect, type PlatformError, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner, CommandLine } from "effect/process"
import { COMMAND_TIMEOUT, KILL_AFTER } from "./constants.ts"
import { CommandFailedError } from "./errors.ts"

// Runs a command to the end and returns what it printed, failing with that output when it exits non-zero.
export const run = Effect.fn("scripts.run")(function* (
  bin: string,
  args: ReadonlyArray<string>,
  cwd: string
): Effect.fn.Return<string, CommandFailedError | PlatformError.PlatformError, ChildProcessSpawner.ChildProcessSpawner> {
  const command = CommandLine.display([bin, ...args])
  const [output, exitCode] = yield* Effect.gen(function* () {
    const handle = yield* ChildProcess.make(bin, [...args], { cwd, stdin: "ignore", forceKillAfter: KILL_AFTER })
    return yield* Effect.all([Stream.mkString(Stream.decodeText(handle.all)), handle.exitCode], { concurrency: "unbounded" })
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({ duration: COMMAND_TIMEOUT, orElse: () => Effect.fail(new CommandFailedError({ command, output: "timed out" })) })
  )
  if (exitCode !== 0) {
    return yield* new CommandFailedError({ command, output })
  }
  return output
})
