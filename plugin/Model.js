// Pure helpers for the stt widget: read the mic from stt's config.json, list the PipeWire sources to pick from, and
// build the command a pick runs. No QML here, so the tests load it in a plain JS context.

// The mic's PipeWire node name from config.json, or "" when stt records from the default source.
function parseMic(text) {
  try {
    var raw = JSON.parse(String(text || ""))
    return raw && typeof raw.mic === "string" ? raw.mic : ""
  } catch (e) {
    return ""
  }
}

// The audio sources plugged in, from Quickshell's PipeWire nodes: [{device, name, short}], name being the description
// and short the nickname the bar shows.
function micChoices(nodes) {
  var list = []
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i]
    if (!n || !n.audio || n.isSink || n.isStream) continue
    var device = String(n.name)
    var name = String(n.description || n.nickname || device)
    list.push({ device: device, name: name, short: String(n.nickname || name) })
  }
  return list
}

function choiceOf(choices, device) {
  for (var i = 0; i < choices.length; i++) if (choices[i].device === device) return choices[i]
  return null
}

// What stt records from: the configured mic, or the default source when none is; present is false when the configured
// mic is not plugged in, so PipeWire falls back to the default.
function selection(mic, choices, defaultDevice) {
  var device = mic !== "" ? mic : defaultDevice
  var choice = choiceOf(choices, device)
  return {
    device: device,
    name: choice ? choice.name : device,
    short: choice ? choice.short : device,
    isDefault: mic === "",
    present: choice !== null,
  }
}

// The `stt config` command that makes stt record from `device`, or from the default source when it is "".
function useMicCommand(stt, device) {
  if (device === "") return [stt, "config", "unset", "mic"]
  return [stt, "config", "set", "mic", device]
}

// Nerd Font Material glyphs.
var glyphs = {
  mic: "\u{f036c}",
  micOff: "\u{f036d}",
  check: "\u{f012c}",
}
