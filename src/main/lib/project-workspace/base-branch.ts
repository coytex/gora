/**
 * Which branch a new task worktree starts from: the explicit choice, else the project's base-branch setting, else the
 * branch checked out in the project root (the live one, only when options.checkedOut is set), else null (the caller falls back to the repository default).
 * Every candidate must exist as a local branch; a stale name is skipped, never fatal.
 */
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { getProjectBaseBranch } from "./settings"

const execFileAsync = promisify(execFile)

export type GitRunner = (cwd: string, args: string[]) => Promise<string>

const defaultRun: GitRunner = async (cwd, args) => (await execFileAsync("git", args, { cwd, timeout: 15_000 })).stdout.trim()

async function localBranchExists(run: GitRunner, repo: string, name: string): Promise<boolean> {
  if (!name || name.startsWith("-")) return false
  try {
    await run(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])
    return true
  } catch {
    return false
  }
}

export interface ResolvedBase {
  branch: string
  source: "setting" | "checked-out"
}

export async function resolveProjectBaseBranch(
  projectId: string,
  repoRoot: string,
  options: { checkedOut?: boolean } = {},
  deps: { run?: GitRunner; setting?: (projectId: string) => string | null } = {},
): Promise<ResolvedBase | null> {
  const run = deps.run ?? defaultRun
  let configured: string | null = null
  try {
    configured = (deps.setting ?? getProjectBaseBranch)(projectId)
  } catch {
    configured = null
  }
  if (configured && (await localBranchExists(run, repoRoot, configured))) return { branch: configured, source: "setting" }
  // Ordinary desktop chats keep the repository default; only orchestrator tasks follow the root's live branch
  if (!options.checkedOut) return null
  try {
    const head = await run(repoRoot, ["symbolic-ref", "--short", "-q", "HEAD"])
    if (head && (await localBranchExists(run, repoRoot, head))) return { branch: head, source: "checked-out" }
  } catch {
    /* detached HEAD or not a repository: the default applies */
  }
  return null
}
