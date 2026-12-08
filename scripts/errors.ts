import { Schema } from "effect"

// Bun.build reported errors for the client bundle.
export class ClientBundleError extends Schema.TaggedError<ClientBundleError, { readonly brand: unique symbol }>()("ClientBundleError", {
  logs: Schema.String,
}) {
  override get message(): string {
    return `bundling the client failed: ${this.logs}`
  }
}

// A command a script runs (tsc, bun pm pack, git, gh) exited with an error or timed out.
export class CommandFailedError extends Schema.TaggedError<CommandFailedError, { readonly brand: unique symbol }>()("CommandFailedError", {
  command: Schema.String,
  output: Schema.String,
}) {
  override get message(): string {
    return `${this.command} failed: ${this.output}`
  }
}

// The release would tag HEAD but pack files that differ from it.
export class UncommittedChangesError extends Schema.TaggedError<UncommittedChangesError, { readonly brand: unique symbol }>()("UncommittedChangesError", {
  files: Schema.String,
}) {
  override get message(): string {
    return `commit these changes before releasing the client:\n${this.files}`
  }
}

// HEAD is on no branch of the remote, so GitHub cannot tag it.
export class UnpushedCommitError extends Schema.TaggedError<UnpushedCommitError, { readonly brand: unique symbol }>()("UnpushedCommitError", {
  commit: Schema.String,
}) {
  override get message(): string {
    return `push ${this.commit} before releasing the client`
  }
}
