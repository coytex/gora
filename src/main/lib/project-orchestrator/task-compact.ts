/**
 * Compact forms of what `project_tasks` returns. The lead's tool result must stay small (a 100-160k reply is refused by
 * the model host and its overflow file cannot be read back): one short row per task, counts instead of long lists, the
 * long parts only on request (`detail`, or `get` for one task).
 */

export const LIST_DEFAULT_LIMIT = 40
export const LIST_MAX_LIMIT = 200

export function clip(text: string | null | undefined, max: number): string | null {
  if (text == null) return null
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}

/** The fields of a full task summary the lead needs to act on a row; reports are one clipped line. */
export function compactTask(task: Record<string, any>): Record<string, unknown> {
  const scope: string[] = Array.isArray(task.scopePaths) ? task.scopePaths : []
  const report = task.report as { summary?: unknown; status?: unknown } | null | undefined
  return {
    id: task.id,
    title: clip(task.title, 100),
    status: task.status,
    provider: task.provider,
    model: task.model,
    ...(task.effort ? { effort: task.effort } : {}),
    ...(task.agent ? { agent: task.agent } : {}),
    mode: task.mode,
    ...(scope.length ? { scopePaths: scope.slice(0, 8), ...(scope.length > 8 ? { scopePathsTotal: scope.length } : {}) } : {}),
    dependsOn: task.dependsOn,
    branch: task.branch ?? null,
    report: report ? { ...(report.status ? { status: report.status } : {}), summary: clip(typeof report.summary === "string" ? report.summary : "", 300) } : null,
    lastError: clip(task.lastError, 300),
    taskChatId: task.taskChatId,
    ...(task.cancelledBy ? { cancelledBy: task.cancelledBy } : {}),
    ...(task.waiting ? { waiting: task.waiting } : {}),
    ...(task.execution?.resolvedModel ? { resolvedModel: task.execution.resolvedModel } : {}),
  }
}

/** A `list` row: one short object per task. */
export function listRow(task: Record<string, any>, queue?: Record<string, any> | null): Record<string, unknown> {
  const deps = Array.isArray(task.dependsOn) ? task.dependsOn.map((dependency: { taskId: string }) => dependency.taskId) : []
  const report = task.report as { summary?: unknown } | null | undefined
  return {
    id: task.id,
    title: clip(task.title, 80),
    status: task.status,
    provider: task.provider,
    model: task.model,
    mode: task.mode,
    ...(deps.length ? { dependsOn: deps } : {}),
    report: report ? clip(typeof report.summary === "string" ? report.summary : "", 160) : null,
    ...(task.lastError ? { lastError: clip(task.lastError, 160) } : {}),
    ...(queue ? { queue: { state: queue.state, ...(queue.position !== undefined ? { position: queue.position } : {}), why: clip(String(queue.why ?? ""), 140) } } : {}),
    ...(task.cancelledBy ? { cancelledBy: task.cancelledBy } : {}),
  }
}

const FILES_SHOWN = 15
const SHARED_SHOWN = 30
const OUTPUT_TAIL = 1_500

/** `integrate`: files as counts plus the first few, skipped tasks as short lines, long check output cut to its tail. */
export function compactIntegration(result: Record<string, any>, detail: boolean): Record<string, unknown> {
  if (detail) return result
  const order: Array<Record<string, any>> = Array.isArray(result.order) ? result.order : []
  const shown = order.filter((item) => !item.skipReason)
  const skipped = order.filter((item) => item.skipReason)
  const shared: Array<{ file: string; taskIds: string[] }> = Array.isArray(result.sharedFiles) ? result.sharedFiles : []
  const checks: Array<Record<string, any>> = Array.isArray(result.checkResults) ? result.checkResults : []
  const { order: _order, sharedFiles: _shared, checkResults: _checks, ...rest } = result
  return {
    ...rest,
    order: shown.map((item) => ({
      taskId: item.taskId, title: clip(item.title, 80), branch: item.branch, uncommitted: item.uncommitted,
      filesCount: item.files.length, files: item.files.slice(0, FILES_SHOWN), ...(item.files.length > FILES_SHOWN ? { filesMore: item.files.length - FILES_SHOWN } : {}),
    })),
    ...(skipped.length ? { skippedCount: skipped.length, skipped: skipped.slice(0, 20).map((item) => ({ taskId: item.taskId, why: clip(item.skipReason, 100) })), ...(skipped.length > 20 ? { skippedMore: skipped.length - 20 } : {}) } : {}),
    sharedFilesCount: shared.length,
    sharedFiles: shared.slice(0, SHARED_SHOWN),
    ...(Array.isArray(rest.failed) ? { failed: rest.failed.map((item: { taskId: string; reason: string }) => ({ taskId: item.taskId, reason: clip(item.reason, 500) })) } : {}),
    ...(checks.length ? { checkResults: checks.map((item) => ({ command: item.command, ok: item.ok, output: typeof item.output === "string" && item.output.length > OUTPUT_TAIL ? `…${item.output.slice(-OUTPUT_TAIL)}` : item.output })) } : {}),
    note: "Compact view: pass detail=true (with taskIds) for every changed file and the full check output.",
  }
}
