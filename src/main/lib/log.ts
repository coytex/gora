/**
 * Scoped logger for the main process and the headless server.
 *
 * `debug` lines are the operational trace of a turn (stream markers, auth
 * method, MCP merge results, session resume). They print in development or
 * with `GORA_DEBUG=1`; a packaged build stays quiet. `info`/`warn`/`error`
 * always print. Never pass secrets or provider payloads to any level.
 */
import { getRuntime } from "../runtime"

export interface Logger {
  debug(message: string, ...rest: unknown[]): void
  info(message: string, ...rest: unknown[]): void
  warn(message: string, ...rest: unknown[]): void
  error(message: string, ...rest: unknown[]): void
}

let forced: boolean | null = null

export function isDebugLoggingEnabled(): boolean {
  if (forced !== null) return forced
  const flag = process.env.GORA_DEBUG
  if (flag === "1" || flag === "true") return true
  if (flag === "0" || flag === "false") return false
  try {
    return !getRuntime().host.isPackaged
  } catch {
    return false
  }
}

/** Tests toggle debug output without touching the environment. */
export function setDebugLoggingForTests(enabled: boolean | null): void {
  forced = enabled
}

export function createLogger(scope: string): Logger {
  const prefix = `[${scope}]`
  return {
    debug: (message, ...rest) => {
      if (isDebugLoggingEnabled()) console.log(`${prefix} ${message}`, ...rest)
    },
    info: (message, ...rest) => console.log(`${prefix} ${message}`, ...rest),
    warn: (message, ...rest) => console.warn(`${prefix} ${message}`, ...rest),
    error: (message, ...rest) => console.error(`${prefix} ${message}`, ...rest),
  }
}
