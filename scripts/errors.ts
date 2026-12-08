import { Schema } from "effect"

// Bun.build reported errors for the client bundle.
export class ClientBundleError extends Schema.TaggedError<ClientBundleError, { readonly brand: unique symbol }>()("ClientBundleError", {
  logs: Schema.String,
}) {
  override get message(): string {
    return `bundling the client failed: ${this.logs}`
  }
}

// A command the pack runs, tsc or bun pm pack, exited with an error.
export class PackCommandError extends Schema.TaggedError<PackCommandError, { readonly brand: unique symbol }>()("PackCommandError", {
  command: Schema.String,
  output: Schema.String,
}) {
  override get message(): string {
    return `${this.command} failed: ${this.output}`
  }
}
