import { defineConfig } from "oxlint"
import tsLint from "ts-lint/config"

export default defineConfig({
  extends: [tsLint],
  // The Omarchy widget's script is plain QML JavaScript: its functions are called from QML, with no exports.
  ignorePatterns: ["plugin/**"],
  options: {
    typeAware: true,
    typeCheck: true,
  },
  rules: {
    "ts-lint/no-unknown": "error",
    "ts-lint/no-try-promise": "off",
  },
})
