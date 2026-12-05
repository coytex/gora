import { and, eq, isNull, ne } from "drizzle-orm"
import { chats, getDatabase, projects } from "../db"
import { internalServiceProjectIds } from "../project-visibility"
import { ensureProjectChat } from "./repository"

export interface AttachLegacyChatsDeps {
  db?: ReturnType<typeof getDatabase>
  /** Default: `ensureProjectChat(...).chat.id`. */
  ensureMainChatId?: (projectId: string) => string
  internalProjectIds?: (rows: { id: string; path: string }[]) => Set<string>
}

export interface AttachLegacyChatsResult {
  projects: number
  mainChatsCreated: number
  attached: number
  failed: Array<{ projectId: string; error: string }>
}

/**
 * Idempotent: ensure a main chat for every non-internal project and attach
 * standalone `kind='workspace'` chats (parent_chat_id IS NULL) to it. Never
 * deletes anything and leaves `updated_at` untouched.
 */
export function attachLegacyChatsToMainChats(deps: AttachLegacyChatsDeps = {}): AttachLegacyChatsResult {
  const db = deps.db ?? getDatabase()
  const rows = db.select({ id: projects.id, path: projects.path }).from(projects).all()
  const internal = (deps.internalProjectIds ?? ((r) => internalServiceProjectIds(db, r)))(rows)
  const result: AttachLegacyChatsResult = { projects: 0, mainChatsCreated: 0, attached: 0, failed: [] }
  for (const project of rows) {
    if (internal.has(project.id)) continue
    result.projects++
    try {
      let mainChatId: string
      if (deps.ensureMainChatId) {
        mainChatId = deps.ensureMainChatId(project.id)
      } else {
        const r = ensureProjectChat(project.id, undefined, db)
        mainChatId = r.chat.id
        if (r.created) result.mainChatsCreated++
      }
      const changes = db
        .update(chats)
        .set({ parentChatId: mainChatId })
        .where(
          and(
            eq(chats.projectId, project.id),
            eq(chats.kind, "workspace"),
            isNull(chats.parentChatId),
            ne(chats.id, mainChatId),
          ),
        )
        .run().changes
      result.attached += changes
    } catch (error) {
      result.failed.push({ projectId: project.id, error: String(error) })
    }
  }
  return result
}
