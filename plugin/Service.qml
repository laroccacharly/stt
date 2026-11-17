import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Services.Pipewire
import "Model.js" as Model

// Reads the mic from stt's config.json and the providers from `stt provider ls --json`, follows the PipeWire sources,
// and switches the mic with `stt config` and the provider with `stt provider set`.
Item {
  id: root

  property var settings: ({})

  readonly property string configPath: {
    var base = Quickshell.env("XDG_CONFIG_HOME")
    return (base ? base : Quickshell.env("HOME") + "/.config") + "/stt/config.json"
  }
  readonly property string sttCommand: settings && settings.command ? String(settings.command) : "stt"

  // The configured node name, "" for the default source.
  property string mic: ""
  readonly property var choices: Model.micChoices(Pipewire.nodes ? Pipewire.nodes.values : [])
  readonly property string defaultDevice: Pipewire.defaultAudioSource ? String(Pipewire.defaultAudioSource.name) : ""
  readonly property var current: Model.selection(mic, choices, defaultDevice)

  property var providers: []
  readonly property var provider: Model.currentProvider(providers)

  // What the running switch says it does, "" when none runs.
  property string actionStatus: ""
  property string lastError: ""
  readonly property bool busy: actionProcess.running

  property string _configText: ""

  function refresh() {
    configFile.reload()
  }

  function readConfig(text) {
    mic = Model.parseMic(text)
    // The provider is in the same file: list them again only when it changed. A change seen while a listing runs is
    // left for the next read, since that listing may predate it.
    if (text === _configText && providers.length > 0) return
    if (providerList.running) return
    _configText = text
    providerList.running = true
  }

  // Makes stt record from `device`, or from the default source when it is "".
  function useMic(device) {
    if (device === mic) return
    runAction(Model.useMicCommand(sttCommand, device), "Switching the mic…")
  }

  function useProvider(choice) {
    if (provider !== null && choice.name === provider.name) return
    runAction(Model.useProviderCommand(sttCommand, choice.name), "Switching to " + choice.label + "…")
  }

  function runAction(command, label) {
    if (actionProcess.running) return
    lastError = ""
    actionStatus = label
    actionProcess.command = command
    actionProcess.running = true
  }

  // stt saves by renaming over the file, which a file watch can lose: poll as well.
  Timer {
    interval: 3000
    repeat: true
    running: true
    onTriggered: root.refresh()
  }

  FileView {
    id: configFile
    path: root.configPath
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: root.readConfig(text())
    onLoadFailed: root.readConfig("")
  }

  Process {
    id: providerList
    command: [root.sttCommand, "provider", "ls", "--json"]
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.providers = Model.parseProviders(text)
    }
  }

  Process {
    id: actionProcess
    command: []
    stdout: StdioCollector { id: actionStdout; waitForEnd: true }
    stderr: StdioCollector { id: actionStderr; waitForEnd: true }
    onExited: function(exitCode) {
      if (exitCode !== 0) {
        var err = String(actionStderr.text || actionStdout.text || "stt failed").trim()
        root.lastError = err.split("\n").slice(-3).join(" ")
      }
      root.actionStatus = ""
      root.refresh()
    }
  }
}
