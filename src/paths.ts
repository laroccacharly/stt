import { homedir } from "node:os"
import { join } from "node:path"

const xdgDirectory = (variable: string, fallback: string) => process.env[variable] || join(homedir(), fallback)

// `$XDG_RUNTIME_DIR/stt`: the phonon socket and PID file.
export const runtimeDirectory = (): string => join(process.env["XDG_RUNTIME_DIR"] || `/run/user/${process.getuid?.() ?? 0}`, "stt")

export const configPath = (): string => join(xdgDirectory("XDG_CONFIG_HOME", ".config"), "stt", "config.json")

export const historyPath = (): string => join(xdgDirectory("XDG_DATA_HOME", ".local/share"), "stt", "history.sqlite")

// uv keys a script's environment on its path, so the phonon scripts are copied to a stable place.
export const cacheDirectory = (): string => join(xdgDirectory("XDG_CACHE_HOME", ".cache"), "stt")

// A local model's socket and the file recording which process owns it.
export const localSocketPath = (id: string): string => join(runtimeDirectory(), `${id}.sock`)

export const localPidPath = (id: string): string => join(runtimeDirectory(), `${id}.pid`)

// The local models' Python scripts in this checkout, and their copies uv runs.
export const pythonScriptPath = (name: string): string => join(import.meta.dir, "..", "python", name)

export const cachedScriptPath = (name: string): string => join(cacheDirectory(), name)

// Schema migrations for the history database.
export const migrationsDirectory: string = join(import.meta.dir, "..", "migrations")

// Hyprland's config directory, where `stt install` writes the End binding and requires it from hyprland.lua.
const hyprDirectory = (): string => join(homedir(), ".config", "hypr")

export const hyprBindingPath = (): string => join(hyprDirectory(), "stt.lua")

export const hyprConfigPath = (): string => join(hyprDirectory(), "hyprland.lua")

// The CLI entry point, which the stt-server service runs.
export const cliScript: string = join(import.meta.dir, "cli", "index.ts")

// The Omarchy bar widget, linked into omarchy-shell's plugins by `stt plugin install`.
export const pluginDirectory: string = join(import.meta.dir, "..", "plugin")
