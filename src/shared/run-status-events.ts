/** Metadata only: an open viewer can refresh without copying model input or output. */
export const RUN_STATUS_CHANGED_CHANNEL = "runs:changed"
export interface RunStatusChangedPayload {
  runId: string
  subChatId: string
  chatId: string
  target: "workspace" | "hub" | "document" | "project-task" | "subagent"
  status: "accepted" | "running" | "completed" | "failed" | "cancelled" | "interrupted" | "uncertain"
  at: number
}
