/**
 * Archive one workspace chat: the single code path of `chats.archive` (the chat menu, the board) and of the board's
 * auto-archive job, so lists, «Отменить» (`chats.restore`) and the archive popover behave the same for both.
 * The chat's terminals die (worktree chats only: local-mode terminals are shared), the worktree stays unless asked.
 */
import { eq } from "drizzle-orm"
import { trackWorkspaceArchived } from "./analytics"
import { chats, getDatabase, projects } from "./db"
import { removeWorktree } from "./git"
import { gitCache } from "./git/cache"
import { terminalManager } from "./terminal/manager"
import { stopAgentProcessesOfChat } from "./agent-processes/service"

export const CHAT_KIND_WORKSPACE = "workspace"

export class ChatNotArchivableError extends Error {
  constructor() {
    super("Chat not found")
  }
}

export function archiveWorkspaceChat(id: string, options: { deleteWorktree?: boolean } = {}) {
  const db = getDatabase()

  // Get chat to check for worktree (before archiving)
  const chat = db.select().from(chats).where(eq(chats.id, id)).get()
  if (!chat || chat.kind !== CHAT_KIND_WORKSPACE) throw new ChatNotArchivableError()

  // Archive immediately (optimistic)
  const result = db.update(chats).set({ archivedAt: new Date() }).where(eq(chats.id, id)).returning().get()

  // Track workspace archived
  trackWorkspaceArchived(id)

  // Kill terminal processes only for worktree-mode workspaces.
  // Local-mode terminals are shared across workspaces on the same project path,
  // so they should not be killed when a single workspace is archived.
  const isLocalMode = !chat.branch
  if (!isLocalMode) {
    // What the agent started with its own tools (dev servers, watchers) is not a terminal of ours: the janitor stops it.
    stopAgentProcessesOfChat(id, "archived")
    terminalManager
      .killByWorkspaceId(id)
      .then((killResult) => {
        if (killResult.killed > 0) console.log(`[chats.archive] Killed ${killResult.killed} terminal session(s) for workspace ${id}`)
      })
      .catch((error) => {
        console.error(`[chats.archive] Error killing processes:`, error)
      })
  }

  // Optionally delete worktree in background (don't await)
  if (options.deleteWorktree && chat.worktreePath && chat.branch) {
    const project = db.select().from(projects).where(eq(projects.id, chat.projectId)).get()
    if (project) {
      removeWorktree(project.path, chat.worktreePath)
        .then((worktreeResult) => {
          if (worktreeResult.success) {
            console.log(`[chats.archive] Deleted worktree for workspace ${id}`)
            // Clear worktreePath since it's deleted (keep branch for reference)
            db.update(chats).set({ worktreePath: null }).where(eq(chats.id, id)).run()
          } else {
            console.warn(`[chats.archive] Failed to delete worktree: ${worktreeResult.error}`)
          }
        })
        .catch((error) => {
          console.error(`[chats.archive] Error removing worktree:`, error)
        })
    }
  }

  // Invalidate git cache for this worktree
  if (chat.worktreePath) {
    gitCache.invalidateStatus(chat.worktreePath)
    gitCache.invalidateParsedDiff(chat.worktreePath)
  }

  return result
}
