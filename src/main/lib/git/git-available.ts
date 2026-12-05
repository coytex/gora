import { execFile } from "node:child_process"

/**
 * Whether the `git` executable can be run. A machine without Git (a fresh Windows install) makes every git call fail
 * with `spawn git ENOENT`; the worktree preflight asks first so the person gets a clear message instead of a stack trace.
 * Only a positive answer is remembered: Git installed while Gora runs is picked up on the next try.
 */
let known = false

export type GitProbe = () => Promise<boolean>
const defaultProbe: GitProbe = () => new Promise(resolve => {
  execFile("git", ["--version"], { timeout: 10_000, windowsHide: true }, error => resolve(!error))
})

export async function isGitAvailable(probe: GitProbe = defaultProbe): Promise<boolean> {
  if (known) return true
  const ok = await probe().catch(() => false)
  if (ok && probe === defaultProbe) known = true
  return ok
}

/** `spawn git ENOENT` or the like: the git binary itself is missing. */
export function isGitMissingError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const code = (error as NodeJS.ErrnoException).code
  const message = error instanceof Error ? error.message : String(error)
  return code === "ENOENT" && /\bgit\b/i.test(message) || /spawn git ENOENT/i.test(message)
}

export function resetGitAvailabilityForTests(): void { known = false }
