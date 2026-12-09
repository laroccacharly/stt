import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Services.Pipewire
import "Model.js" as Model

// Talks to stt-server's HTTP API (`/v1/settings`) with XMLHttpRequest at the URL it writes to `~/.portless/stt.url`,
// and follows PipeWire sources for the mic list. Spawns no CLI processes and polls nothing while reachable and idle.
Item {
  id: root

  property string serverUrl: ""
  readonly property string notRunning: "stt-server is not running. Start it with: stt service install"

  property bool reachable: false
  // The configured PipeWire node name, "" for the default source.
  property string mic: ""
  readonly property var choices: Model.micChoices(Pipewire.nodes ? Pipewire.nodes.values : [])
  readonly property string defaultDevice: Pipewire.defaultAudioSource ? String(Pipewire.defaultAudioSource.name) : ""
  readonly property var current: Model.selection(mic, choices, defaultDevice)

  property var providers: []
  readonly property var provider: Model.currentProvider(providers)
  property var switchingTo: null
  property string switchError: ""
  // Why the CPU model stands in for the chosen GPU model, "" when it does not.
  property string fallback: ""
  // The GPU's memory ({usedMiB, totalMiB}), null while stt-server cannot read it.
  property var gpu: null
  readonly property var gpuSummary: Model.gpuSummary(gpu)
  // True while the panel is open, so the GPU's memory stays current.
  property bool watching: false

  // Status for an in-flight mutation from this panel.
  property string actionStatus: ""
  property string lastError: ""
  property bool requestInFlight: false
  readonly property bool busy: requestInFlight || switchingTo !== null

  readonly property string statusText: {
    if (!reachable) return notRunning
    if (lastError !== "") return lastError
    if (switchError !== "") return switchError
    if (switchingTo !== null) return "Switching to " + switchingTo.label + "…"
    if (actionStatus !== "") return actionStatus
    return fallback
  }
  readonly property bool statusIsError: !reachable || lastError !== "" || switchError !== ""

  function applySettings(snapshot) {
    if (!snapshot) return
    mic = snapshot.mic
    providers = snapshot.providers
    switchingTo = snapshot.switchingTo
    switchError = snapshot.switchError
    fallback = snapshot.fallback
    gpu = snapshot.gpu
  }

  function request(method, path, body, onDone, onError) {
    if (root.serverUrl === "") {
      root.reachable = false
      if (onError) onError(root.notRunning)
      return
    }
    var xhr = new XMLHttpRequest()
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== XMLHttpRequest.DONE) return
      if (xhr.status === 0) {
        root.reachable = false
        if (onError) onError(root.notRunning)
        return
      }
      root.reachable = true
      if (xhr.status >= 200 && xhr.status < 300) {
        var snapshot = Model.parseSettings(xhr.responseText)
        if (snapshot) root.applySettings(snapshot)
        if (onDone) onDone(snapshot)
      } else {
        var message = method + " " + path + ": HTTP " + xhr.status
        try {
          var parsed = JSON.parse(xhr.responseText)
          if (parsed && typeof parsed.message === "string" && parsed.message !== "") message = parsed.message
        } catch (e) {}
        if (onError) onError(message)
      }
    }
    xhr.open(method, root.serverUrl + path)
    if (body !== null) xhr.setRequestHeader("Content-Type", "application/json")
    xhr.send(body === null ? "" : JSON.stringify(body))
  }

  function refresh() {
    request("GET", "/v1/settings", null, function () {
      root.lastError = ""
    }, function (err) {
      if (root.reachable) root.lastError = err
    })
  }

  function useMic(device) {
    if (!reachable || requestInFlight || device === mic) return
    lastError = ""
    actionStatus = "Switching the mic…"
    requestInFlight = true
    request("PUT", "/v1/settings/mic", { mic: device }, function () {
      root.requestInFlight = false
      root.actionStatus = ""
    }, function (err) {
      root.requestInFlight = false
      root.actionStatus = ""
      root.lastError = err
    })
  }

  function useProvider(choice) {
    if (!reachable || busy) return
    if (provider !== null && choice.name === provider.name) return
    lastError = ""
    switchError = ""
    actionStatus = "Switching to " + choice.label + "…"
    requestInFlight = true
    request("PUT", "/v1/settings/provider", { provider: choice.name }, function () {
      root.requestInFlight = false
      root.actionStatus = ""
    }, function (err) {
      root.requestInFlight = false
      root.actionStatus = ""
      root.lastError = err
      root.refresh()
    })
  }

  // stt-server binds an OS-assigned loopback port, so the URL changes with every start.
  FileView {
    id: urlFile
    path: Quickshell.env("HOME") + "/.portless/stt.url"
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: {
      root.serverUrl = Model.normalizeServerUrl(text())
      root.refresh()
    }
    onLoadFailed: {
      root.serverUrl = ""
      root.reachable = false
    }
  }

  Timer {
    interval: Model.gpuRefreshMs
    repeat: true
    running: root.watching && root.reachable && root.switchingTo === null
    onTriggered: root.refresh()
  }

  // Only runs while waiting for stt-server to come up or while a model download/switch is in flight.
  // While unreachable it rereads stt.url instead, whose load refreshes: a restarted server writes a new URL there.
  Timer {
    interval: root.switchingTo !== null ? 1000 : 5000
    repeat: true
    running: !root.reachable || root.switchingTo !== null
    onTriggered: {
      if (!root.reachable) urlFile.reload()
      else root.refresh()
    }
  }
}
