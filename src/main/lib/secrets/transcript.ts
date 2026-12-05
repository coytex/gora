/** Stored-transcript redaction (R2): runs inside the two sub_chats.messages write paths. */
import { workspaceStatement, type WorkspaceIntelligenceDatabase } from "../workspace-intelligence/activity"
import { getRedactorForProject } from "./redactor"

/** Replaces vault values in message parts with [secret:NAME]; the messages are returned unchanged when there is nothing to hide. */
export function redactMessagesForSubChat<T>(database: WorkspaceIntelligenceDatabase, subChatId: string, messages: T[]): T[] {
  try {
    const row = workspaceStatement(
      database,
      "SELECT c.project_id AS project_id FROM sub_chats s JOIN chats c ON c.id = s.chat_id WHERE s.id = ?",
    ).get(subChatId) as { project_id?: string | null } | undefined
    const redactor = getRedactorForProject(row?.project_id ?? null)
    if (redactor.size === 0) return messages
    return messages.map(m => redactor.redactDeep(m))
  } catch {
    return messages
  }
}
