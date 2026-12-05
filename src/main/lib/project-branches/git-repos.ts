/** Plain git behind the branch list: the worktrees of a repository and a few cheap facts about each. Never throws. */
import { realpathSync } from "node:fs"
import { execWithShellEnv } from "../git/shell-env"
import { runLimited } from "../preview-version/git"

export type GitRunner = (cwd: string, args: string[], timeoutMs?: number) => Promise<string>

const GIT_TIMEOUT_MS = 8_000
const OUTPUT_BYTES = 2 * 1024 * 1024

export const runGit: GitRunner = async (cwd, args, timeoutMs = GIT_TIMEOUT_MS) => {
  const { stdout } = await runLimited(() => execWithShellEnv("git", args, { cwd, timeout: timeoutMs, maxBuffer: OUTPUT_BYTES }))
  return stdout.trim()
}

export const tryGit = async (run: GitRunner, cwd: string, args: string[], timeoutMs?: number): Promise<string | null> => {
  try { return await run(cwd, args, timeoutMs) } catch { return null }
}

export const realDir = (dir: string): string => {
  try { return realpathSync(dir) } catch { return dir }
}

export interface WorktreeEntry {
  dir: string
  head: string | null
  branch: string | null
  detached: boolean
  bare: boolean
  prunable: boolean
}

/** `git worktree list --porcelain`: the first entry is the repository's main checkout. */
export function parseWorktreeList(text: string): WorktreeEntry[] {
  const out: WorktreeEntry[] = []
  let cur: WorktreeEntry | null = null
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd()
    if (line.startsWith("worktree ")) {
      cur = { dir: line.slice("worktree ".length), head: null, branch: null, detached: false, bare: false, prunable: false }
      out.push(cur)
    } else if (!cur) continue
    else if (line.startsWith("HEAD ")) cur.head = line.slice(5)
    else if (line.startsWith("branch ")) cur.branch = line.slice(7).replace(/^refs\/heads\//, "")
    else if (line === "detached") cur.detached = true
    else if (line === "bare") cur.bare = true
    else if (line.startsWith("prunable")) cur.prunable = true
  }
  return out
}

export const GORA_EXCLUDE = ":(exclude).gora"

export interface WorktreeFacts {
  dirty: boolean
  /** Paths that differ from `base` (committed, changed or new), capped. */
  files: string[]
  lastCommitAt: number | null
  ahead: number | null
  behind: number | null
}

const CAP = 500

/** Facts about one checkout against the main checkout's commit (`baseHead`, null for the main checkout itself). */
export async function worktreeFacts(run: GitRunner, dir: string, baseHead: string | null): Promise<WorktreeFacts> {
  const [status, last, counts, base] = await Promise.all([
    tryGit(run, dir, ["status", "--porcelain", "--", ".", GORA_EXCLUDE]),
    tryGit(run, dir, ["log", "-1", "--format=%ct"]),
    baseHead ? tryGit(run, dir, ["rev-list", "--left-right", "--count", `${baseHead}...HEAD`]) : Promise.resolve(null),
    baseHead ? tryGit(run, dir, ["merge-base", "HEAD", baseHead]) : Promise.resolve(null),
  ])
  const files = new Set<string>()
  for (const line of (status ?? "").split("\n")) {
    const path = line.slice(3).split(" -> ").pop()?.trim()
    if (path) files.add(path.replace(/^"|"$/g, ""))
  }
  if (base) {
    const diff = await tryGit(run, dir, ["diff", "--name-only", base, "--", ".", GORA_EXCLUDE])
    for (const f of (diff ?? "").split("\n")) if (f) files.add(f)
  }
  const [behind, ahead] = (counts ?? "").split(/\s+/).map((n) => Number.parseInt(n, 10))
  const ts = Number.parseInt(last ?? "", 10)
  return {
    dirty: (status ?? "") !== "",
    files: [...files].slice(0, CAP),
    lastCommitAt: Number.isFinite(ts) ? ts * 1000 : null,
    ahead: counts !== null && Number.isFinite(ahead) ? ahead! : null,
    behind: counts !== null && Number.isFinite(behind) ? behind! : null,
  }
}
