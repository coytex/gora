/**
 * The desktop app's diagnostics log.
 *
 * A packaged Gora.app has no terminal: everything the main process printed
 * went to /dev/null, so a frozen window, a crashed renderer or a tunnel that
 * kept dropping left no trace at all. This module:
 *
 *   - tees console.log/info/warn/error of the main process into
 *     `<logs>/main.log` (macOS: ~/Library/Logs/Gora/main.log), rotated by
 *     size: main.log, main.log.1, main.log.2;
 *   - records renderer and child-process trouble: render-process-gone,
 *     unresponsive / responsive (with how long the window was stuck),
 *     did-fail-load, child-process-gone, and renderer console messages of
 *     level warning and above.
 *
 * What never goes into the file: message text, tokens and file contents.
 * The tee only sees what the code already prints (one-line events, errors
 * with stacks); on top of that every entry is passed through `redactLogText`
 * (key-shaped strings, bearer tokens, URL query strings, token-like fields)
 * and cut to a fixed length, and the handlers here log reasons, codes and
 * durations only.
 *
 * No `electron` import: the entry point passes the app and web contents in,
 * so the file runs under vitest.
 */
import { closeSync, mkdirSync, openSync, renameSync, rmSync, statSync, writeSync } from "node:fs"
import { dirname } from "node:path"
import { format } from "node:util"
import { redactSecrets } from "../../shared/secret-patterns"

export const MAIN_LOG_MAX_BYTES = 5 * 1024 * 1024
/** main.log plus two rotated files. */
export const MAIN_LOG_FILES = 3
/** One entry (an error with its stack fits; an accidental dump does not). */
export const MAX_ENTRY_CHARS = 4_000
/** A renderer console message. */
export const MAX_RENDERER_MESSAGE_CHARS = 600

export type LogLevel = "LOG" | "WARN" | "ERROR"

/** Tokens and anything shaped like one, out of a line that is about to be written. */
export function redactLogText(text: string): string {
  return redactSecrets(text)
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]")
    // token=…, "password": "…", api_key: … — the value goes, the name stays.
    .replace(
      /((?:token|secret|password|passwd|api[_-]?key|authorization|cookie)["']?\s*[=:]\s*["']?)[^\s"'&,;)}\]]{6,}/gi,
      "$1[redacted]",
    )
    // Query strings carry OAuth codes (`?code=…&state=…`) and signed links.
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#"']+)\?[^\s#"']+/gi, "$1?[redacted]")
}

const cut = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max)}… [+${text.length - max} chars]` : text

export interface LogFile {
  readonly path: string
  write(level: LogLevel, text: string): void
  close(): void
}

/**
 * Append-only log with size rotation. Writes are synchronous (an entry must
 * survive the crash it describes) and never throw: after a failed write the
 * file is reopened once on the next entry, and if that fails too logging
 * stops for this run.
 */
export function createLogFile(options: { path: string; maxBytes?: number; files?: number; now?: () => Date }): LogFile {
  const { path } = options
  const maxBytes = options.maxBytes ?? MAIN_LOG_MAX_BYTES
  const files = Math.max(1, options.files ?? MAIN_LOG_FILES)
  const now = options.now ?? (() => new Date())
  let fd: number | null = null
  let size = 0
  let failures = 0

  const open = () => {
    mkdirSync(dirname(path), { recursive: true })
    fd = openSync(path, "a", 0o600)
    size = statSync(path).size
  }
  const rotate = () => {
    if (fd !== null) closeSync(fd)
    fd = null
    rmSync(`${path}.${files - 1}`, { force: true })
    for (let index = files - 2; index >= 1; index -= 1) {
      try { renameSync(`${path}.${index}`, `${path}.${index + 1}`) } catch { /* not there yet */ }
    }
    if (files > 1) renameSync(path, `${path}.1`)
    else rmSync(path, { force: true })
    open()
  }

  return {
    path,
    write(level, text) {
      if (failures > 1) return
      try {
        if (fd === null) open()
        const entry = `${now().toISOString()} ${level.padEnd(5)} ${cut(redactLogText(text), MAX_ENTRY_CHARS)}\n`
        const bytes = Buffer.byteLength(entry)
        if (size > 0 && size + bytes > maxBytes) rotate()
        writeSync(fd!, entry)
        size += bytes
        failures = 0
      } catch {
        failures += 1
        try { if (fd !== null) closeSync(fd) } catch { /* already gone */ }
        fd = null
      }
    },
    close() {
      try { if (fd !== null) closeSync(fd) } catch { /* already gone */ }
      fd = null
    },
  }
}

type ConsoleMethod = "log" | "info" | "warn" | "error"
const CONSOLE_LEVELS: Record<ConsoleMethod, LogLevel> = { log: "LOG", info: "LOG", warn: "WARN", error: "ERROR" }

/**
 * Copy console.log/info/warn/error into `file`, formatted as the console
 * formats them (errors with their stacks). The original methods still run.
 * Returns the undo.
 */
export function teeConsole(file: LogFile, target: Pick<Console, ConsoleMethod> = console): () => void {
  const originals = {} as Record<ConsoleMethod, (...args: unknown[]) => void>
  for (const method of Object.keys(CONSOLE_LEVELS) as ConsoleMethod[]) {
    const original = target[method] as (...args: unknown[]) => void
    originals[method] = original
    ;(target as Record<ConsoleMethod, (...args: unknown[]) => void>)[method] = (...args: unknown[]) => {
      try { file.write(CONSOLE_LEVELS[method], format(...args)) } catch { /* logging never breaks the caller */ }
      original.apply(target, args)
    }
  }
  return () => {
    for (const method of Object.keys(originals) as ConsoleMethod[]) {
      ;(target as Record<ConsoleMethod, (...args: unknown[]) => void>)[method] = originals[method]
    }
  }
}

/** The part of Electron's WebContents this module uses. */
export interface WatchedWebContents {
  id: number
  getType(): string
  on(event: string, listener: (...args: any[]) => void): unknown
}

/** `scheme://host/path` of a URL, never its query or fragment; "" when unparseable. */
function urlWithoutQuery(value: unknown): string {
  if (typeof value !== "string" || !value) return ""
  try {
    const url = new URL(value)
    return url.protocol === "file:" ? `file://…/${url.pathname.split("/").pop() ?? ""}` : `${url.origin}${url.pathname}`
  } catch {
    return ""
  }
}

const RENDERER_LEVELS = ["debug", "info", "warning", "error"]

/**
 * Record a web contents' trouble: its renderer process dying, the page not
 * answering (and for how long), a failed load, and console warnings/errors
 * of the app's own windows (pages inside a preview <webview> are other
 * people's sites: their console is not ours to keep).
 */
export function watchWebContents(
  contents: WatchedWebContents,
  file: LogFile,
  now: () => number = Date.now,
): void {
  const type = contents.getType()
  const who = `${type} #${contents.id}`
  let unresponsiveSince: number | null = null

  contents.on("render-process-gone", (_event: unknown, details: { reason?: string; exitCode?: number } = {}) => {
    file.write("ERROR", `[diag] ${who}: renderer process gone (reason ${details.reason ?? "unknown"}, exit code ${details.exitCode ?? "?"})`)
    unresponsiveSince = null
  })
  contents.on("unresponsive", () => {
    if (unresponsiveSince !== null) return
    unresponsiveSince = now()
    file.write("WARN", `[diag] ${who}: unresponsive`)
  })
  contents.on("responsive", () => {
    if (unresponsiveSince === null) return
    const seconds = (now() - unresponsiveSince) / 1000
    unresponsiveSince = null
    file.write("WARN", `[diag] ${who}: responsive again after ${seconds.toFixed(1)} s`)
  })
  contents.on("did-fail-load", (_event: unknown, errorCode: number, errorDescription: string, validatedURL: string, isMainFrame: boolean) => {
    // -3 is ERR_ABORTED: a navigation replaced by another one, not a failure.
    if (errorCode === -3) return
    file.write("ERROR", `[diag] ${who}: load failed (${errorCode} ${errorDescription}) ${isMainFrame ? "main frame" : "sub frame"} ${urlWithoutQuery(validatedURL)}`)
  })
  if (type !== "window") return
  contents.on("console-message", (event: { level?: unknown; message?: unknown; lineNumber?: unknown; sourceId?: unknown }, ...legacy: unknown[]) => {
    // Electron 35+: details on the event; before that: (event, level, message, line, sourceId).
    const rawLevel = event?.level ?? legacy[0]
    const level = typeof rawLevel === "number" ? RENDERER_LEVELS[rawLevel] : rawLevel
    if (level !== "warning" && level !== "error") return
    const message = String(event?.message ?? legacy[1] ?? "")
    const line = event?.lineNumber ?? legacy[2]
    const source = String(event?.sourceId ?? legacy[3] ?? "").split(/[\\/]/).pop()?.split("?")[0] ?? ""
    file.write(level === "error" ? "ERROR" : "WARN", `[renderer #${contents.id}] ${cut(message, MAX_RENDERER_MESSAGE_CHARS)}${source ? ` (${source}:${String(line ?? "?")})` : ""}`)
  })
}

/** The part of Electron's `app` this module uses. */
export interface WatchedApp {
  on(event: string, listener: (...args: any[]) => void): unknown
}

/** Every web contents the app creates, plus GPU / utility processes that die. */
export function watchApp(app: WatchedApp, file: LogFile, now: () => number = Date.now): void {
  app.on("web-contents-created", (_event: unknown, contents: WatchedWebContents) => watchWebContents(contents, file, now))
  app.on("child-process-gone", (_event: unknown, details: { type?: string; reason?: string; exitCode?: number; name?: string; serviceName?: string } = {}) => {
    const name = details.name ?? details.serviceName
    file.write("ERROR", `[diag] child process gone: ${details.type ?? "unknown"}${name ? ` (${name})` : ""}, reason ${details.reason ?? "unknown"}, exit code ${details.exitCode ?? "?"}`)
  })
}

/** One line per change of the server connection or its SSH tunnel (never the token or URL). */
export function connectionLine(status: {
  kind: string
  status: string
  lastError: string | null
  tunnel: { status: string; attempt?: number; delayMs?: number; pid?: number; reason?: string } | null
}): string {
  const tunnel = status.tunnel
  const tunnelText = !tunnel ? "no tunnel"
    : tunnel.status === "up" ? `tunnel up (ssh pid ${tunnel.pid ?? "?"})`
    : tunnel.status === "starting" ? `tunnel starting (attempt ${tunnel.attempt ?? "?"})`
    : tunnel.status === "reconnecting" ? `tunnel reconnecting (attempt ${tunnel.attempt ?? "?"}, in ${Math.round((tunnel.delayMs ?? 0) / 1000)} s)`
    : tunnel.status === "failed" ? `tunnel failed (${tunnel.reason ?? "unknown"})`
    : `tunnel ${tunnel.status}`
  return `[diag] server connection: ${status.status}, ${tunnelText}${status.lastError && status.status !== "connected" ? ` — ${status.lastError}` : ""}`
}
