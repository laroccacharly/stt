import { join } from "node:path"

export const CLI = join(import.meta.dir, "..", "src", "cli", "index.ts")
export const FIXTURES = join(import.meta.dir, "fixtures")
export const MIGRATIONS = join(import.meta.dir, "..", "migrations")
export const MODEL_JS = join(import.meta.dir, "..", "plugin", "Model.js")
export const EFFECT_PACKAGE = join(import.meta.dir, "..", "node_modules", "effect")

export const fixture = (name: string): string => join(FIXTURES, name)
