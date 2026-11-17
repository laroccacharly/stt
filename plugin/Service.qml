import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Services.Pipewire
import "Model.js" as Model

// Reads the mic from stt's config.json, follows the PipeWire sources, and switches the mic with `stt config`.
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

  property string lastError: ""
  readonly property bool busy: switchProcess.running

  function refresh() {
    configFile.reload()
  }

  // Makes stt record from `device`, or from the default source when it is "".
  function useMic(device) {
    if (switchProcess.running || device === mic) return
    lastError = ""
    switchProcess.command = Model.useMicCommand(sttCommand, device)
    switchProcess.running = true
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
    onLoaded: root.mic = Model.parseMic(text())
    onLoadFailed: root.mic = ""
  }

  Process {
    id: switchProcess
    command: []
    stdout: StdioCollector { id: switchStdout; waitForEnd: true }
    stderr: StdioCollector { id: switchStderr; waitForEnd: true }
    onExited: function(exitCode) {
      if (exitCode !== 0) {
        var err = String(switchStderr.text || switchStdout.text || "stt config failed").trim()
        root.lastError = err.split("\n").slice(-3).join(" ")
      }
      root.refresh()
    }
  }
}
