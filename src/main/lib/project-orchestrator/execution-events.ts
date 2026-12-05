import { getRuntime } from "../../runtime"
import type { RunRecord } from "../runs/registry"

/** A status refresh carries only committed execution identity, never content. */
export function publishTaskExecutionStatus(record: RunRecord): void {
  try {
    getRuntime().events.publish("runs:changed", {
      runId: record.id, subChatId: record.subChatId, chatId: record.chatId,
      target: record.target, status: record.status, at: record.updatedAt,
    })
  } catch {
    // A disconnected viewer cannot affect an executing or completed agent.
  }
}
