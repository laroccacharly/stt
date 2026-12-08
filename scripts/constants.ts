import { Duration } from "effect"

// How long a command the scripts run may take, and how long it gets to exit once interrupted.
export const COMMAND_TIMEOUT = Duration.minutes(1)
export const KILL_AFTER = Duration.seconds(5)

// The GitHub repository the client is released from, as `client-v<version>`.
export const RELEASE_REPO = "laroccacharly/stt"
export const RELEASE_TAG_PREFIX = "client-v"
