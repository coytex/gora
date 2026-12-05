/**
 * The list of a project's branches: its repositories' worktrees (git is the source of truth), joined with the chats and
 * tasks that work in them, the «в сайте» records and the owner's labels. Short-lived cache: the tab polls.
 */
import { createHash } from "node:crypto"
import { relative, isAbsolute } from "node:path"
import type { KvSqlite } from "../db/kv"
import { BRANCH_ROLES, MAIN_BRANCH_ID, branchSource, type BranchOwner, type BranchRole, type ProjectBranch, type ProjectBranchList } from "../../../shared/project-branches"
import { slug } from "../../../shared/structure"
import { loadSnapshot } from "../structure/kv-store"
import { copyDirs } from "../structure/repo-layout"
import { loadBranchMeta } from "./store"
import { checkoutsBelowSync, resolveRepoRoot } from "./repo-root"
import { parseWorktreeList, realDir, tryGit, worktreeFacts, type GitRunner, type WorktreeEntry } from "./git-repos"

export interface BranchChatRow {
  id: string
  name: string | null
  worktreePath: string | null
  branch: string | null
  kind?: string | null
}

export interface BranchDeps {
  run: GitRunner
  project(projectId: string): { id: string; name: string; path: string } | null
  chats(projectId: string): BranchChatRow[]
  taskOf(chatId: string): { id: string; title: string; status: string } | null
  /** The chat's work was added to the main site and not undone. */
  appliedOf(chatId: string): boolean
  sqlite?: KvSqlite
  now(): number
}

const MAX_REPOS = 4
const MAX_BRANCHES = 60
const TTL_MS = 3_000

const cache = new Map<string, { at: number; value: Promise<ProjectBranchList> }>()
export function forgetBranchList(projectId?: string): void {
  if (projectId) for (const key of [...cache.keys()]) { if (key.startsWith(`${projectId}|`)) cache.delete(key) }
  else cache.clear()
}

const emptyList = (repoRoot: string | null = null): ProjectBranchList => ({ hasRepo: false, repoRoot, mainBranch: null, branches: [] })

/** A folder name for the id: inside the project its relative path, outside a short hash of the absolute one. */
function idFor(projectPath: string, dir: string): string {
  const rel = relative(realDir(projectPath), dir)
  if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return slug(rel.split(/[\\/]/).join("-")) || "branch"
  return `wt-${createHash("sha1").update(dir).digest("hex").slice(0, 6)}`
}

interface Repo { dir: string; primary: boolean; relDir: string }

/** The repositories of a project: the one the site runs on, then the other primary clones below the project folder. */
function reposOf(projectPath: string, repoRoot: string): Repo[] {
  const repos: Repo[] = [{ dir: realDir(repoRoot), primary: true, relDir: relOf(projectPath, repoRoot) }]
  try {
    const below = checkoutsBelowSync(projectPath)
    const copies = new Set(copyDirs(below))
    for (const c of below) {
      if (c.kind !== "primary" || copies.has(c.dir)) continue
      const abs = realDir(c.dir ? `${projectPath.replace(/\/+$/, "")}/${c.dir}` : projectPath)
      if (repos.some((r) => r.dir === abs) || repos.length >= MAX_REPOS) continue
      repos.push({ dir: abs, primary: false, relDir: c.dir })
    }
  } catch { /* the main repository alone */ }
  return repos
}

function relOf(projectPath: string, dir: string): string {
  const rel = relative(realDir(projectPath), realDir(dir))
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel.split("\\").join("/") : rel === "" ? "" : dir
}

export function listProjectBranches(projectId: string, deps: BranchDeps): Promise<ProjectBranchList> {
  const key = `${projectId}|${deps.sqlite ? "t" : ""}`
  const hit = cache.get(key)
  if (hit && deps.now() - hit.at < TTL_MS) return hit.value
  const value = compute(projectId, deps).catch(() => emptyList())
  cache.set(key, { at: deps.now(), value })
  return value
}

async function compute(projectId: string, deps: BranchDeps): Promise<ProjectBranchList> {
  const project = deps.project(projectId)
  if (!project) return emptyList()
  const repoRoot = resolveRepoRoot(project.path)
  const top = await tryGit(deps.run, repoRoot, ["rev-parse", "--show-toplevel"])
  if (!top) return emptyList(repoRoot)
  const mainTop = realDir(top)
  const repos = reposOf(project.path, mainTop)
  // the main repository's root is what git says, even when the project folder is a sub-folder of it
  repos[0] = { ...repos[0]!, dir: mainTop }

  const chats = deps.chats(projectId)
  const meta = loadBranchMeta(projectId, deps.sqlite)
  const taken = new Set<string>()
  const branches: ProjectBranch[] = []
  let mainBranch: string | null = null

  for (const [repoIndex, repo] of repos.entries()) {
    const listed = await tryGit(deps.run, repo.dir, ["worktree", "list", "--porcelain"])
    const entries = parseWorktreeList(listed ?? "").filter((e) => !e.bare).map((e) => ({ ...e, dir: realDir(e.dir) }))
    if (entries.length === 0) continue
    // the repository's main checkout: the one at the repository folder (the first entry otherwise)
    const primary = entries.find((e) => e.dir === repo.dir) ?? entries[0]!
    if (repoIndex === 0) mainBranch = primary.branch
    const ordered = [primary, ...entries.filter((e) => e !== primary).sort((a, b) => (a.dir < b.dir ? -1 : 1))]
    for (const entry of ordered.slice(0, MAX_BRANCHES)) {
      const isPrimary = entry === primary
      const isMain = isPrimary && repoIndex === 0
      let id = isMain ? MAIN_BRANCH_ID : idFor(project.path, entry.dir)
      for (let n = 2; taken.has(id); n++) id = `${isMain ? "main" : idFor(project.path, entry.dir)}-${n}`
      taken.add(id)
      const owner = ownerOf(entry, isPrimary, chats, deps)
      const facts = await worktreeFacts(deps.run, entry.dir, isPrimary ? null : primary.head)
      const m = meta[id]
      const defaultRole: BranchRole = isMain ? "main" : owner ? "feature" : "unknown"
      const role = m?.role && BRANCH_ROLES.includes(m.role) ? m.role : defaultRole
      branches.push({
        id, repo: repo.relDir, dir: entry.dir, relDir: relOf(project.path, entry.dir),
        branch: entry.branch, head: entry.head ? entry.head.slice(0, 8) : null, detached: entry.detached,
        isPrimary, role, label: m?.label ?? null, purpose: m?.purpose ?? null,
        owner: owner?.owner ?? null, applied: owner ? deps.appliedOf(owner.owner.chatId) : false,
        ahead: facts.ahead, behind: facts.behind, dirty: facts.dirty, changedFiles: facts.files.length, lastCommitAt: facts.lastCommitAt,
        snapshotAt: loadSnapshot(projectId, branchSource(id), deps.sqlite)?.extractedAt ?? null,
      })
    }
  }
  return { hasRepo: branches.length > 0, repoRoot: mainTop, mainBranch, branches }
}

/** The chat (with its task) that works in a checkout: by folder first, by branch name second; a task's chat before a plain one. */
function ownerOf(entry: WorktreeEntry, isPrimary: boolean, chats: BranchChatRow[], deps: BranchDeps): { owner: BranchOwner } | null {
  // the main checkout belongs to the project, not to one chat
  if (isPrimary) return null
  const byDir = chats.filter((c) => c.worktreePath && realDir(c.worktreePath) === entry.dir)
  const found = byDir.length ? byDir : entry.branch ? chats.filter((c) => c.branch === entry.branch) : []
  if (found.length === 0) return null
  const withTask = found.map((c) => ({ chat: c, task: deps.taskOf(c.id) }))
  const pick = withTask.find((x) => x.task) ?? withTask[0]!
  return { owner: { chatId: pick.chat.id, chatName: pick.chat.name, taskId: pick.task?.id ?? null, taskTitle: pick.task?.title ?? null, taskStatus: pick.task?.status ?? null } }
}

export const findBranch = (list: ProjectBranchList, id: string): ProjectBranch | null => list.branches.find((b) => b.id === id) ?? null
