import { CHAT_MESSAGES_CHANGED_CHANNEL, type ChatMessagesChangedPayload } from "../../../shared/chat-events"
import { getRuntime } from "../../runtime"
import { workspaceStatement, type WorkspaceIntelligenceDatabase } from "./activity"

/** Writes of one sub-chat inside this window become one event (a turn appends several times in a row). */
export const MESSAGES_CHANGED_COALESCE_MS = 120

const pending = new Map<string, { revision: number; timer: ReturnType<typeof setTimeout> }>()

function publish(database: WorkspaceIntelligenceDatabase, subChatId: string, revision: number): void {
  try {
    const row = workspaceStatement(database, "SELECT chat_id FROM sub_chats WHERE id = ?").get(subChatId) as { chat_id: string } | null
    if (!row) return
    const payload: ChatMessagesChangedPayload = { subChatId, chatId: row.chat_id, revision, at: Date.now() }
    getRuntime().events.publish(CHAT_MESSAGES_CHANGED_CHANNEL, payload)
  } catch {
    // A viewer notification never changes what was written (and tests run without a runtime).
  }
}

/**
 * The transcript of a sub-chat changed, written by anyone: a desktop or phone turn, the Telegram bridge,
 * the CLI, a task report or a background-job note. The one event every connected client refreshes from.
 */
export function announceMessagesChanged(database: WorkspaceIntelligenceDatabase, subChatId: string, revision: number): void {
  const waiting = pending.get(subChatId)
  if (waiting) {
    waiting.revision = Math.max(waiting.revision, revision)
    return
  }
  const entry = {
    revision,
    timer: setTimeout(() => {
      pending.delete(subChatId)
      publish(database, subChatId, entry.revision)
    }, MESSAGES_CHANGED_COALESCE_MS),
  }
  entry.timer.unref?.()
  pending.set(subChatId, entry)
}
