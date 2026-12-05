import { statSync } from "node:fs"

/**
 * Which stored project paths exist on THIS runtime.
 *
 * A profile that moved from a Mac to a server (or back) keeps projects whose
 * `path` only exists on the other machine. Runtime probes that walk every
 * project (`codex mcp list --json` per project cwd, Claude `.mcp.json`
 * discovery) must not spawn there: Node reports `spawn … ENOENT` for a
 * missing cwd, once per project per refresh, and the probe tells nothing.
 *
 * `isProjectPathAvailable` answers from the filesystem every time (a path
 * can appear after a mount), logs the first miss once per path and keeps the
 * set of unavailable paths for callers that want to show it.
 */

const unavailable = new Map<string, { since: number }>()

export interface ProjectPathCheckOptions {
  /** Where to log the first miss (default console.warn). */
  log?: (message: string) => void
  /** Filesystem probe (tests). */
  isDirectory?: (path: string) => boolean
  /** Who is asking, for the log line. */
  purpose?: string
}

function defaultIsDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export function isProjectPathAvailable(path: string, options: ProjectPathCheckOptions = {}): boolean {
  const probe = options.isDirectory ?? defaultIsDirectory
  if (probe(path)) {
    if (unavailable.delete(path)) {
      ;(options.log ?? console.warn)(`[projects] "${path}" is available on this runtime again`)
    }
    return true
  }
  if (!unavailable.has(path)) {
    unavailable.set(path, { since: Date.now() })
    ;(options.log ?? console.warn)(
      `[projects] "${path}" does not exist on this runtime; skipping ${options.purpose ?? "runtime probes"} for it (project kept)`,
    )
  }
  return false
}

/** Project paths seen missing on this runtime (and not seen again since). */
export function unavailableProjectPaths(): string[] {
  return [...unavailable.keys()].sort((a, b) => a.localeCompare(b))
}

export function isProjectPathMarkedUnavailable(path: string): boolean {
  return unavailable.has(path)
}

export function resetProjectRuntimePathsForTests(): void {
  unavailable.clear()
}
