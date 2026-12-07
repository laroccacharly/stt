// Pure helpers for the stt widget: parse stt-server's `/v1/settings` response and list PipeWire sources.
// No QML here, so the tests load it in a plain JS context.

var DEFAULT_SERVER_URL = "http://127.0.0.1:4318"

function normalizeServerUrl(url) {
  var trimmed = String(url || "")
    .trim()
    .replace(/\/+$/, "")
  return trimmed !== "" ? trimmed : DEFAULT_SERVER_URL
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

// Parses stt-server's GET/PUT `/v1/settings` JSON snapshot, or null when unreadable.
function parseSettings(text) {
  try {
    var raw = JSON.parse(String(text || ""))
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.providers)) return null
    var providers = raw.providers.map(function (p) {
      return { name: String(p.name), label: String(p.label), current: p.current === true }
    })
    var switchingTo =
      raw.switchingTo && typeof raw.switchingTo === "object" ? { name: String(raw.switchingTo.name), label: String(raw.switchingTo.label) } : null
    return {
      provider: typeof raw.provider === "string" ? raw.provider : "",
      providers: providers,
      mic: typeof raw.mic === "string" ? raw.mic : "",
      switchingTo: switchingTo,
      switchError: typeof raw.switchError === "string" ? raw.switchError : "",
    }
  } catch (e) {
    return null
  }
}

function currentProvider(providers) {
  for (var i = 0; i < providers.length; i++) if (providers[i].current) return providers[i]
  return null
}

// Nerd Font Material glyphs.
var glyphs = {
  mic: "\u{f036c}",
  micOff: "\u{f036d}",
  check: "\u{f012c}",
}
