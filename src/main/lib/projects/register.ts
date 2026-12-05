/**
 * The one place a folder becomes a Gora project: insert the row (or refresh
 * the existing one for that path) with its git remote, and make sure the
 * project has its main chat. Used by `projects.create`, `openFolder`,
 * `createNew`, the GitHub clone wrapper and the hub `project_manager` tool.
 * Callers validate the path first (approved roots for devices).
 */
import { basename } from "node:path"
import { eq } from "drizzle-orm"
import { trackProjectOpened } from "../analytics"
import { getDatabase, projects } from "../db"
import { getGitRemoteInfo } from "../git"
import { resolveMainChatId } from "../project-orchestrator/repository"
import { invalidatePrivateProjectsCache } from "../project-visibility"

export type ProjectRow = typeof projects.$inferSelect

export interface RegisterProjectOptions {
  /** Display name for a new row; defaults to the folder's basename. */
  name?: string
  /** Existing row: refresh git info and updatedAt (openFolder), or return it untouched (create). */
  refreshExisting?: boolean
  /** A new row starts private (the flag is set by the insert itself, never visible as normal). */
  visibility?: "normal" | "private"
  /** A new row is shared with team members (`projects.access = 'all'`): set when a member creates it, so they see their own project. */
  sharedWithMembers?: boolean
}

export async function registerProject(path: string, options: RegisterProjectOptions = {}): Promise<{ project: ProjectRow; created: boolean }> {
  const db = getDatabase()
  const existing = db.select().from(projects).where(eq(projects.path, path)).get()
  if (existing && !options.refreshExisting) {
    resolveMainChatId(existing.id)
    return { project: existing, created: false }
  }
  const gitInfo = await getGitRemoteInfo(path)
  const git = {
    gitRemoteUrl: gitInfo.remoteUrl,
    gitProvider: gitInfo.provider,
    gitOwner: gitInfo.owner,
    gitRepo: gitInfo.repo,
  }
  if (existing) {
    const updated = db.update(projects).set({ updatedAt: new Date(), ...git }).where(eq(projects.id, existing.id)).returning().get()!
    resolveMainChatId(updated.id)
    trackProjectOpened({ id: updated.id, hasGitRemote: !!gitInfo.remoteUrl })
    return { project: updated, created: false }
  }
  // A concurrent registration of the same path may have won meanwhile.
  const raced = db.select().from(projects).where(eq(projects.path, path)).get()
  if (raced) return { project: raced, created: false }
  const created = db
    .insert(projects)
    .values({ name: options.name?.trim() || basename(path) || path, path, ...git, ...(options.visibility ? { visibility: options.visibility } : {}), ...(options.sharedWithMembers && options.visibility !== "private" ? { access: "all" } : {}) })
    .returning()
    .get()
  if (!created) throw new Error("Insert returned no row")
  if (options.visibility === "private") invalidatePrivateProjectsCache()
  resolveMainChatId(created.id)
  trackProjectOpened({ id: created.id, hasGitRemote: !!gitInfo.remoteUrl })
  return { project: created, created: true }
}
