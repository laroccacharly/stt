import { join } from "node:path"

const projectRoot = join(import.meta.dir, "..")

export const clientFile = (name: string): string => join(projectRoot, "client", name)

// Where `bun run pack:client` puts the tarball.
export const clientDistDirectory = join(projectRoot, "dist", "client")

export const tscBin = join(projectRoot, "node_modules", ".bin", "tsc")

export const projectDirectory = projectRoot
