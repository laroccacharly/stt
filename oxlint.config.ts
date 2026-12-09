import tsLint, { defineConfig } from "ts-lint/config"

export default defineConfig({
  extends: [tsLint],
  // The Omarchy widget's script is plain QML JavaScript: its functions are called from QML, with no exports.
  ignorePatterns: ["plugin/**"],
  rules: {
    "ts-lint/no-unknown": "error",
    "ts-lint/no-try-promise": "off",
  },
  overrides: [
    {
      // What End runs imports no Effect, which costs ~90 ms to load: plain Node APIs keep the key press to one request.
      files: ["src/cli/toggle.ts"],
      rules: {
        "effecttsgo/async-function": "off",
        "effecttsgo/global-console": "off",
        "effecttsgo/global-fetch": "off",
        "effecttsgo/global-json": "off",
        "effecttsgo/new-promise": "off",
        "effecttsgo/node-builtin-import": "off",
        "effecttsgo/process-env": "off",
      },
    },
    {
      // The one place that reads the environment and builds paths, as plain strings at module load: effect-lib's json-store
      // and the CLI's command tree need the config path before any Effect runs.
      files: ["**/paths.ts"],
      rules: {
        "effecttsgo/node-builtin-import": "off",
        "effecttsgo/process-env": "off",
      },
    },
  ],
})
