/**
 * A task branch name the orchestrator chose (`project_tasks create` branchName, e.g. feat/design-contract):
 * checked as a git ref name and for uniqueness before anything is created. Without one the name is generated.
 */
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { eq } from "drizzle-orm"
import { getDatabase, projects } from "../db"
import { resolveRepoRoot } from "../project-branches/repo-root"

const execFileAsync = promisify(execFile)

/** Why `name` cannot be a branch name (git's check-ref-format rules, applied without git), or null. */
export function branchNameFormatProblem(name: string): string | null {
  if (!name || name.length > 200) return "branchName must be 1-200 characters."
  if (name.startsWith("-")) return "branchName must not start with a dash."
  if (/[\x00-\x20\x7f~^:?*\[\\]/.test(name)) return "branchName must not contain spaces, control characters or any of ~ ^ : ? * [ \\."
  if (name.includes("..") || name.includes("@{") || name.includes("//")) return "branchName must not contain \"..\", \"@{\" or \"//\"."
  if (name === "@" || name.endsWith("/") || name.endsWith(".") || name.startsWith("/")) return "branchName must not be \"@\", start with \"/\" or end with \"/\" or \".\"."
  for (const part of name.split("/")) {
    if (part.startsWith(".") || part.endsWith(".lock")) return "No part of branchName may start with \".\" or end with \".lock\"."
  }
  return null
}

/**
 * Why `name` clashes with one of the branch names in `existing`, or null. Besides the same name: git cannot hold
 * `feat` and `feat/x` together (a ref is a file or a directory), and a case-insensitive filesystem cannot hold
 * `Feat` and `feat`; both would fail later at `git worktree add -b`, possibly after earlier tasks of a batch exist.
 */
export function branchNameClash(name: string, existing: readonly string[]): string | null {
  const lower = name.toLowerCase()
  for (const other of existing) {
    const otherLower = other.toLowerCase()
    if (other === name) return `A branch named "${name}" already exists in the project repository: choose another branchName.`
    if (otherLower === lower) return `The branch "${other}" differs from "${name}" only in letter case, which clashes on case-insensitive filesystems: choose another branchName.`
    if (lower.startsWith(`${otherLower}/`)) return `The branch "${other}" exists, so "${name}" cannot be created under it (git cannot have both): choose another branchName.`
    if (otherLower.startsWith(`${lower}/`)) return `The branch "${other}" exists under "${name}/", so "${name}" cannot be a branch (git cannot have both): choose another branchName.`
  }
  return null
}

/**
 * A problem with using `name` for a new task branch of the project (bad name, an existing or conflicting branch);
 * null when free. Fails closed: a project or repository that cannot be checked is a problem, not a yes.
 */
export async function taskBranchProblem(projectId: string, name: string): Promise<string | null> {
  const format = branchNameFormatProblem(name)
  if (format) return format
  let repo: string
  try {
    const project = getDatabase().select({ path: projects.path }).from(projects).where(eq(projects.id, projectId)).get()
    if (!project) return `Cannot check branchName "${name}": the project was not found.`
    repo = resolveRepoRoot(project.path)
    if (!repo) return `Cannot check branchName "${name}": the project has no repository path.`
  } catch (error) {
    return `Cannot check branchName "${name}": ${error instanceof Error ? error.message : String(error)}`
  }
  try {
    await execFileAsync("git", ["check-ref-format", `refs/heads/${name}`], { cwd: repo, timeout: 15_000 })
  } catch (error) {
    // Exit status 1 is git saying the name is invalid; anything else (no repository, no git) is a failed check.
    if ((error as { code?: unknown }).code === 1) return `"${name}" is not a valid git branch name.`
    return `Cannot check branchName "${name}": ${error instanceof Error ? error.message : String(error)}`
  }
  try {
    const { stdout } = await execFileAsync("git", ["for-each-ref", "--format=%(refname:strip=2)", "refs/heads"], { cwd: repo, timeout: 15_000, maxBuffer: 16 * 1024 * 1024 })
    return branchNameClash(name, stdout.split("\n").map((line) => line.trim()).filter(Boolean))
  } catch (error) {
    return `Cannot check branchName "${name}" against the repository's branches: ${error instanceof Error ? error.message : String(error)}`
  }
}
