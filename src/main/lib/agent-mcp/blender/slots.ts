/**
 * Cross-process CPU slots: renders from every agent session on the machine
 * share a small number of slots so a few parallel chats cannot saturate the
 * server. A slot is a file created exclusively and holding the owner's pid;
 * one whose pid is gone (or that is older than `staleMs`) is taken over.
 */
import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs"
import { join } from "node:path"

export class SlotTimeoutError extends Error {}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

function stale(file: string, staleMs: number): boolean {
  try {
    const [pidText] = readFileSync(file, "utf8").split(" ")
    const pid = Number.parseInt(pidText ?? "", 10)
    if (Number.isFinite(pid) && !alive(pid)) return true
    return Date.now() - statSync(file).mtimeMs > staleMs
  } catch {
    return true
  }
}

export interface SlotLease { release(): void; index: number; waitedMs: number }

export async function acquireSlot(options: {
  dir: string
  max: number
  timeoutMs: number
  staleMs?: number
  signal?: AbortSignal
  pollMs?: number
  /** File name prefix: a separate pool of slots (default "slot"). */
  prefix?: string
  /** The pid that owns the slot (default: this process); the slot is free once it is gone. */
  pid?: number
  /** What the slots are for, in the timeout message. */
  what?: string
}): Promise<SlotLease> {
  mkdirSync(options.dir, { recursive: true })
  const started = Date.now()
  const staleMs = options.staleMs ?? 2 * 60 * 60 * 1000
  for (;;) {
    for (let index = 0; index < options.max; index += 1) {
      const file = join(options.dir, `${options.prefix ?? "slot"}-${index}`)
      try {
        const fd = openSync(file, "wx")
        writeSync(fd, `${options.pid ?? process.pid} ${Date.now()}`)
        closeSync(fd)
        let released = false
        return {
          index,
          waitedMs: Date.now() - started,
          release() {
            if (released) return
            released = true
            try { unlinkSync(file) } catch { /* already taken over or removed */ }
          },
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
        if (stale(file, staleMs)) {
          try { unlinkSync(file) } catch { /* another process took it over first */ }
        }
      }
    }
    if (options.signal?.aborted) throw new Error("Cancelled while waiting for a render slot.")
    if (Date.now() - started > options.timeoutMs) throw new SlotTimeoutError(`All ${options.max} ${options.what ?? "render slots"} are busy (other sessions are using them); try again shortly.`)
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 250))
  }
}
