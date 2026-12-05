/**
 * Kimi's ACP agent ends a prompt without an ACP error when the provider refuses the request (a monthly or 5-hour quota, an
 * auth failure): the stream has no content and no error, and the reason lives only in the CLI's own session log
 * (`<kimi home>/sessions/<working dir>/session_<id>/logs/kimi-code.log`, one `llm request failed ... errorMessage="..."` line).
 * Reading it lets Gora say the real reason (and mark the engine as at its limit) instead of guessing «check your sign-in».
 */
import { closeSync, existsSync, openSync, readdirSync, readSync, fstatSync } from "node:fs"
import { join } from "node:path"
import { kimiHome } from "../../provider-connect/kimi"

export interface KimiTurnError { name: string | null; message: string; statusCode: number | null; at: number | null }

const TAIL_BYTES = 96 * 1024
const MAX_MESSAGE = 400

/** The last `llm request failed` of a log tail, or null. Pure: tested without files. */
export function parseKimiTurnError(logTail: string, sinceMs = 0): KimiTurnError | null {
  const lines = logTail.split("\n")
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i] ?? ""
    if (!/llm request failed/i.test(line)) continue
    const at = Date.parse(line.slice(0, 24))
    // An older turn's failure is not this turn's reason (the log is per session and lives on).
    if (Number.isFinite(at) && at < sinceMs) return null
    const message = line.match(/errorMessage="((?:[^"\\]|\\.)*)"/)?.[1]
    if (!message) continue
    return {
      name: line.match(/errorName=([A-Za-z0-9_]+)/)?.[1] ?? null,
      message: message.replace(/\\"/g, '"').replace(/\s+/g, " ").trim().slice(0, MAX_MESSAGE),
      statusCode: Number(line.match(/statusCode=(\d{3})/)?.[1]) || null,
      at: Number.isFinite(at) ? at : null,
    }
  }
  return null
}

function readTail(path: string): string | null {
  let fd: number | null = null
  try {
    fd = openSync(path, "r")
    const size = fstatSync(fd).size
    const length = Math.min(size, TAIL_BYTES)
    const buffer = Buffer.alloc(length)
    readSync(fd, buffer, 0, length, size - length)
    return buffer.toString("utf8")
  } catch {
    return null
  } finally {
    if (fd !== null) try { closeSync(fd) } catch { /* ignore */ }
  }
}

/** The provider's refusal of this session's last request since `sinceMs`, as Kimi's own log records it. Never throws. */
export function readKimiTurnError(sessionId: string | null | undefined, sinceMs: number, home: string = kimiHome()): KimiTurnError | null {
  if (!sessionId || !/^[A-Za-z0-9_-]{8,80}$/.test(sessionId)) return null
  try {
    const root = join(home, "sessions")
    if (!existsSync(root)) return null
    for (const workDir of readdirSync(root)) {
      const log = join(root, workDir, `session_${sessionId}`, "logs", "kimi-code.log")
      if (!existsSync(log)) continue
      const tail = readTail(log)
      return tail ? parseKimiTurnError(tail, sinceMs) : null
    }
  } catch {
    return null
  }
  return null
}

/** What the owner reads: the provider's own words, with the engine named. */
export function kimiTurnErrorText(error: KimiTurnError): string {
  return `Kimi: ${error.message}`
}
