/**
 * The folders a chat's agent may hand files out of: its working folder and
 * its project folder (real paths). Lives apart from the tool code so the
 * file-delivery module and the orchestrator tools share one definition
 * without importing each other.
 */
import { realpathSync } from "node:fs"
import { eq } from "drizzle-orm"
import { chats, getDatabase, projects } from "../db"

export function chatRoots(chatId: string): string[] {
  const db = getDatabase()
  const chat = db.select().from(chats).where(eq(chats.id, chatId)).get()
  if (!chat) return []
  const project = db.select().from(projects).where(eq(projects.id, chat.projectId)).get()
  const roots = [chat.worktreePath, project?.path].filter((root): root is string => Boolean(root))
  return roots.flatMap((root) => { try { return [realpathSync(root)] } catch { return [] } })
}
