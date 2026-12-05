/**
 * A per-scene lock across MCP processes: two chats (or two engines) in one
 * project each run their own MCP server with their own in-memory Blender, and
 * a change made in one is only visible to the other through the saved .blend.
 * A mutating call holds this lock from before the bridge re-reads the file
 * (bridge-py.ts, sync_from_disk) until it has saved, so changes are applied one
 * after the other and none is lost. A lock whose owner pid is gone, or that is
 * older than `staleMs`, is taken over.
 */
import { createHash } from "node:crypto"
import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs"
import { join } from "node:path"
import { alive } from "./slots"

export class SceneLockTimeoutError extends Error {}

export function lockFileFor(dir: string, scenePath: string): string {
  return join(dir, `scene-${createHash("sha256").update(scenePath).digest("hex").slice(0, 16)}.lock`)
}

function stale(file: string, staleMs: number): boolean {
  try {
    const pid = Number.parseInt(readFileSync(file, "utf8").split(" ")[0] ?? "", 10)
    if (Number.isFinite(pid) && !alive(pid)) return true
    return Date.now() - statSync(file).mtimeMs > staleMs
  } catch {
    return true
  }
}

/** Take the lock (waiting up to `timeoutMs`); returns the release function. */
export async function acquireSceneLock(options: { dir: string; scenePath: string; timeoutMs: number; staleMs?: number; signal?: AbortSignal; pollMs?: number }): Promise<() => void> {
  mkdirSync(options.dir, { recursive: true })
  const file = lockFileFor(options.dir, options.scenePath)
  const started = Date.now()
  for (;;) {
    try {
      const fd = openSync(file, "wx")
      writeSync(fd, `${process.pid} ${Date.now()}`)
      closeSync(fd)
      let released = false
      return () => {
        if (released) return
        released = true
        try { unlinkSync(file) } catch { /* taken over or removed */ }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      if (stale(file, options.staleMs ?? 40 * 60_000)) {
        try { unlinkSync(file) } catch { /* another process took it over first */ }
        continue
      }
    }
    if (options.signal?.aborted) throw new Error("Cancelled while waiting for the scene.")
    if (Date.now() - started > options.timeoutMs) throw new SceneLockTimeoutError("Another session is changing this scene right now; try again in a moment.")
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 100))
  }
}
