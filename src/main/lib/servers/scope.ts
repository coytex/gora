/** Chat -> project -> attached-server scope for the agent tools (design §3). */
import { eq } from "drizzle-orm"
import { chats, getDatabase } from "../db"
import { getServersService } from "./index"
import type { ResolveAttachedResult, ServerRecord } from "./types"

export function projectIdForChat(chatId: string): string | null {
  try {
    const row = getDatabase().select({ projectId: chats.projectId }).from(chats).where(eq(chats.id, chatId)).get()
    return row?.projectId ?? null
  } catch {
    return null
  }
}

export function attachedServersForChat(chatId: string): ServerRecord[] {
  const projectId = projectIdForChat(chatId)
  return projectId ? getServersService().attachedServers(projectId) : []
}

export function resolveAttachedForChat(chatId: string, ref: string): ResolveAttachedResult {
  return getServersService().resolveAttached(projectIdForChat(chatId), ref)
}
