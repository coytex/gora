/**
 * Core dumps of agent processes: off, and swept away when a task ends.
 *
 * Why: on 2026-11-28 crashing dev servers and test runners left core files of 400 MB - 11 GB in task worktrees
 * (one of them reached an integration commit). The container had `ulimit -c unlimited`. Children inherit the
 * limit of the server process, so lowering it once at startup covers every engine, shell and dev server it starts
 * afterwards. Lowering needs no privilege. `prlimit` (util-linux) does it on a running pid; without it nothing
 * changes and the sweep below still removes what a crash left.
 */
import { execFile } from "node:child_process"
import { closeSync, lstatSync, openSync, readSync, readdirSync, unlinkSync } from "node:fs"
import { join } from "node:path"

export function disableCoreDumps(pid: number = process.pid, run: typeof execFile = execFile): Promise<boolean> {
  if (process.platform !== "linux") return Promise.resolve(false)
  return new Promise((resolve) => {
    try {
      run("prlimit", [`--pid=${pid}`, "--core=0:0"], { timeout: 5_000 }, (error) => resolve(!error))
    } catch {
      resolve(false)
    }
  })
}

/** Only dumps named like the kernel names them: `core` or `core.<pid>`. */
export const CORE_NAME = /^core(\.\d+)?$/
const MIN_CORE_BYTES = 1024 * 1024
const SKIP_DIRS = new Set(["node_modules", ".git", ".next", ".venv", "venv"])

/** An ELF file whose e_type is ET_CORE (4): a real dump, never a source file or folder that happens to be called core. */
export function isElfCore(path: string): boolean {
  let fd: number | null = null
  try {
    fd = openSync(path, "r")
    const head = Buffer.alloc(20)
    if (readSync(fd, head, 0, 20, 0) < 20) return false
    if (head[0] !== 0x7f || head[1] !== 0x45 || head[2] !== 0x4c || head[3] !== 0x46) return false
    const little = head[5] !== 2
    return (little ? head.readUInt16LE(16) : head.readUInt16BE(16)) === 4
  } catch {
    return false
  } finally {
    if (fd !== null) try { closeSync(fd) } catch { /* ignore */ }
  }
}

export interface CoreSweepResult {
  removed: string[]
  bytes: number
}

/** Remove core dumps under a task folder (depth 3, no dependency or VCS folders). Never throws. */
export function removeCoreFiles(root: string, maxDepth = 3): CoreSweepResult {
  const result: CoreSweepResult = { removed: [], bytes: 0 }
  const visit = (dir: string, depth: number): void => {
    let entries: string[]
    try { entries = readdirSync(dir) } catch { return }
    for (const name of entries) {
      const path = join(dir, name)
      let info
      try { info = lstatSync(path) } catch { continue }
      if (info.isSymbolicLink()) continue
      if (info.isDirectory()) {
        if (depth < maxDepth && !SKIP_DIRS.has(name)) visit(path, depth + 1)
        continue
      }
      if (!info.isFile() || !CORE_NAME.test(name) || info.size < MIN_CORE_BYTES || !isElfCore(path)) continue
      try {
        unlinkSync(path)
        result.removed.push(path)
        result.bytes += info.size
      } catch { /* leave it */ }
    }
  }
  if (root) visit(root, 0)
  return result
}
