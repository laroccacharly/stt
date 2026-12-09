import { BunServices } from "@effect/platform-bun"
import { Layer, Logger } from "effect"
import * as Credentials from "effect-lib/credentials"
import * as FileLogger from "effect-lib/logger"
import { pluginCommand } from "effect-lib/omarchy-plugin"
import * as Portless from "effect-lib/portless"
import { Command } from "effect/cli"
import { FetchHttpClient } from "effect/http"
import { SttClient } from "../../client/index.ts"
import packageJson from "../../package.json" with { type: "json" }
import { Ffmpeg } from "../audio/ffmpeg.ts"
import { Microphone } from "../audio/microphone.ts"
import { Cohere, CohereNano } from "../cohere/cohere.ts"
import { Notifier } from "../desktop/notifier.ts"
import { Paster } from "../desktop/paster.ts"
import { FluidSpeech } from "../fluid/fluid.ts"
import { History } from "../history/history.ts"
import { ApiKey, OpenRouter } from "../openrouter/openrouter.ts"
import { Paths } from "../paths.ts"
import { Phonon } from "../phonon/phonon.ts"
import { Qwen } from "../qwen/qwen.ts"
import { configCommand } from "./commands/config.ts"
import { toggleCommand, toggleDictation, transcribeCommand } from "./commands/dictation.ts"
import { historyCommand } from "./commands/history.ts"
import { installCommand, uninstallCommand } from "./commands/hyprland.ts"
import { phononCommand } from "./commands/phonon.ts"
import { providerCommand } from "./commands/provider.ts"
import { serverCommand, serviceCommand } from "./commands/server.ts"

const secrets = Credentials.make([ApiKey])

const stt = Command.make("stt", {}, () => toggleDictation).pipe(
  Command.withDescription("Speech to text for Hyprland; with no command, toggles dictation"),
  Command.withSubcommands([
    FileLogger.logsCommand({ name: "stt" }),
    toggleCommand,
    transcribeCommand,
    providerCommand,
    configCommand,
    historyCommand,
    ...secrets.commands,
    installCommand,
    uninstallCommand,
    phononCommand,
    serverCommand,
    serviceCommand,
    pluginCommand(Paths.useSync((paths) => ({ root: paths.pluginDirectory }))),
  ])
)

// Logs go to stderr, so `stt transcribe` prints the transcript alone and the server's journal has both.
const AppLive = Layer.mergeAll(
  SttClient.layerDiscovered(),
  Portless.registryLayer(),
  Ffmpeg.layer,
  Microphone.layer,
  Notifier.layer,
  Paster.layer,
  Phonon.layer,
  FluidSpeech.layer,
  Cohere.layer,
  CohereNano.layer,
  Qwen.layer,
  OpenRouter.layer,
  Layer.succeed(Logger.LogToStderr, true)
).pipe(
  Layer.provideMerge(History.layer.pipe(Layer.provide(Ffmpeg.layer))),
  Layer.provideMerge(Paths.layer),
  Layer.provideMerge(secrets.layer(Credentials.bunKeyring())),
  Layer.provideMerge(Layer.mergeAll(BunServices.layer, FetchHttpClient.layer))
)

FileLogger.runMain(Command.run(stt, { version: packageJson.version }), { logger: { name: "stt" }, services: AppLive })
