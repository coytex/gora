import type BetterSqlite from "better-sqlite3"
import { getSqlite } from "../db"
import { getTask } from "./repository"
import { getTaskExecutionView, stepLabel } from "./execution-view"
import { acpOutputText, isAcpDynamicToolName, parseAcpProxyInput, unwrapAcpCall, unwrapAcpToolOutput } from "../../../shared/acp-tool-unwrap"

/** One tool call of a task's current run, as the «Фоновые» panel draws it. */
export interface TaskLiveStep {
  id: string
  tool: string
  /** A short target: the file, command, pattern or address. */
  label: string | null
  /** ms since the epoch: when the call was recorded. */
  at: number
  /** The call has an answer (a result or an error). */
  done: boolean
  isError: boolean
  /** The few input fields a row needs, each cut short. */
  input: Record<string, string>
  /** What the agent called the step («ls …/gora-messages»), for ACP agents that run their own tools; null otherwise. */
  title?: string | null
  /** The result as text, cut short; null while the call has none (or the engine kept none). */
  output?: string | null
  /** Exit status of a command that reported one. */
  exitCode?: number | null
}

/** What a task is doing right now, read from the events of its current run (not from saved messages). */
export interface TaskLiveSteps {
  runId: string | null
  /** A run of the task is in flight. */
  live: boolean
  startedAt: number | null
  eventCount: number
  /** The newest event of the run or of a subagent under it: silence is measured from here. */
  lastEventAt: number | null
  /** Tool calls in total in this run, and the newest ones (oldest first). */
  stepCount: number
  steps: TaskLiveStep[]
  /** The newest call that has no answer yet. */
  current: { tool: string; label: string | null; since: number; title?: string | null } | null
  /** The end of what the agent wrote last. */
  textTail: string | null
}

export const LIVE_STEPS_LIMIT = 60
const INPUT_KEYS = ["file_path", "path", "command", "pattern", "url", "query", "description", "prompt"] as const
const INPUT_VALUE_MAX = 300
const OUTPUT_MAX = 1_500
/** More events than steps: an ACP agent announces one call many times, and every announcement is an event. */
const EVENTS_PER_STEP = 8
/** A result bigger than this (a whole file) is not read for the panel. */
const OUTPUT_PAYLOAD_MAX = 200_000
const TEXT_TAIL_MAX = 600

type InputFields = Parameters<typeof stepLabel>[0]

function clipOutput(text: string): string | null {
  const body = text.trimEnd()
  if (!body) return ""
  return body.length > OUTPUT_MAX ? `${body.slice(0, OUTPUT_MAX - 1)}…` : body
}

/** The text of a recorded result (the raw proxy shape or an unwrapped one); an error's own text when it has no output. */
function outputOf(output: unknown, errorText: string | null): string | null {
  const text = acpOutputText(unwrapAcpToolOutput(null, output).output)
  const stderr = output && typeof output === "object" && typeof (output as Record<string, unknown>).stderr === "string" ? ((output as Record<string, unknown>).stderr as string) : ""
  if (text !== null) return clipOutput(stderr && !text.trim() ? stderr : text)
  if (errorText) return clipOutput(errorText)
  if (output === undefined || output === null) return null
  return clipOutput(JSON.stringify(output) ?? "")
}

function exitOf(output: unknown): number | null {
  if (!output || typeof output !== "object") return null
  const record = output as Record<string, unknown>
  const metadata = record.metadata && typeof record.metadata === "object" ? (record.metadata as Record<string, unknown>) : {}
  for (const value of [record.exit_code, record.exitCode, metadata.exit, metadata.exitCode]) if (typeof value === "number") return value
  return null
}

function clip(value: unknown): string | null {
  if (typeof value !== "string") return null
  const text = value.trim()
  if (!text) return null
  return text.length > INPUT_VALUE_MAX ? `${text.slice(0, INPUT_VALUE_MAX - 1)}…` : text
}

/** The live steps of the run `runId` (and the silence of the subagents `childRunIds` under it). Pure over the events table. */
export function readRunLiveSteps(
  sqlite: BetterSqlite.Database,
  runId: string,
  childRunIds: readonly string[] = [],
  live = true,
): TaskLiveSteps {
  const stats = sqlite.prepare("SELECT COUNT(*) AS n, MAX(created_at) AS last FROM run_events WHERE run_id = ?").get(runId) as { n: number; last: number | null }
  let lastEventAt = stats.last
  for (const child of childRunIds) {
    const row = sqlite.prepare("SELECT MAX(created_at) AS last FROM run_events WHERE run_id = ?").get(child) as { last: number | null }
    if (row.last !== null && (lastEventAt === null || row.last > lastEventAt)) lastEventAt = row.last
  }
  const calls = sqlite.prepare(`
    SELECT seq, created_at AS at, json_extract(payload, '$.toolCallId') AS id, json_extract(payload, '$.toolName') AS tool,
      json_extract(payload, '$.input.file_path') AS file_path, json_extract(payload, '$.input.path') AS path,
      json_extract(payload, '$.input.command') AS command, json_extract(payload, '$.input.pattern') AS pattern,
      json_extract(payload, '$.input.url') AS url, json_extract(payload, '$.input.query') AS query,
      json_extract(payload, '$.input.description') AS description, json_extract(payload, '$.input.prompt') AS prompt,
      json_extract(payload, '$.input._acpTitle') AS acp_title,
      CASE WHEN json_extract(payload, '$.toolName') LIKE 'acp%dynamic_tool' THEN payload END AS proxy
    FROM run_events WHERE run_id = ? AND type = 'tool-input-available' AND json_valid(payload)
    ORDER BY seq DESC LIMIT ?
  `).all(runId, LIVE_STEPS_LIMIT * EVENTS_PER_STEP) as Array<{ seq: number; at: number; id: unknown; tool: unknown; acp_title?: unknown; proxy?: unknown } & InputFields & { prompt?: unknown }>
  calls.reverse()
  const total = (sqlite.prepare("SELECT COUNT(DISTINCT json_extract(payload, '$.toolCallId')) AS n FROM run_events WHERE run_id = ? AND type = 'tool-input-available'").get(runId) as { n: number }).n
  // The result of each call: a string, or the parts of it a row shows (the full text can be a whole file).
  const answered = new Map<string, { isError: boolean; output: string | null; exitCode: number | null }>()
  if (calls.length) {
    // Only the results of the calls the panel shows: a run's tail can hold hundreds of other (large) results.
    const callIds = [...new Set(calls.flatMap((call) => (typeof call.id === "string" && call.id ? [call.id] : [])))]
    const rows = sqlite.prepare(`
      SELECT type, json_extract(payload, '$.toolCallId') AS id,
        CASE WHEN length(payload) < ${OUTPUT_PAYLOAD_MAX} THEN payload END AS body, json_extract(payload, '$.errorText') AS error_text
      FROM run_events
      WHERE run_id = ? AND type IN ('tool-output-available', 'tool-output-error') AND seq >= ? AND json_valid(payload)
        AND json_extract(payload, '$.toolCallId') IN (${callIds.map(() => "?").join(",") || "NULL"})
    `).all(runId, calls[0]!.seq, ...callIds) as Array<{ type: string; id: unknown; body: unknown; error_text: unknown }>
    for (const row of rows) {
      if (typeof row.id !== "string") continue
      answered.set(row.id, { isError: row.type === "tool-output-error", output: null, exitCode: null })
      const entry = answered.get(row.id)!
      if (typeof row.body === "string") {
        try {
          const payload = JSON.parse(row.body) as { output?: unknown }
          entry.output = outputOf(payload.output, row.type === "tool-output-error" && typeof row.error_text === "string" ? row.error_text : null)
          entry.exitCode = exitOf(payload.output)
        } catch { /* a payload that does not parse has no text */ }
      } else if (typeof row.error_text === "string") entry.output = clipOutput(row.error_text)
    }
  }
  const stepAt = new Map<string, number>()
  const steps: TaskLiveStep[] = []
  for (const call of calls) {
    if (typeof call.tool !== "string" || !call.tool) continue
    const id = typeof call.id === "string" && call.id ? call.id : `seq-${call.seq}`
    const input: Record<string, string> = {}
    let tool = call.tool
    let title: string | null = typeof call.acp_title === "string" && call.acp_title.trim() ? call.acp_title.trim() : null
    let fields: InputFields = call
    // An ACP agent's call before it was unwrapped (older runs): its tool is the library proxy, its facts are in the input.
    if (isAcpDynamicToolName(call.tool) && typeof call.proxy === "string") {
      try {
        const proxy = parseAcpProxyInput((JSON.parse(call.proxy) as { input?: unknown }).input)
        if (proxy) {
          const unwrapped = unwrapAcpCall(proxy)
          tool = unwrapped.tool ?? "Tool"
          title = unwrapped.title || null
          fields = unwrapped.input
        }
      } catch { /* an unreadable payload stays as the proxy */ }
    }
    for (const key of INPUT_KEYS) {
      const value = clip((fields as Record<string, unknown>)[key])
      if (value) input[key] = value
    }
    const label = stepLabel(fields) ?? (title && title !== tool ? title : null)
    const settled = answered.get(id)
    const step: TaskLiveStep = {
      id, tool, label, at: typeof call.at === "number" ? call.at : 0, done: settled !== undefined, isError: settled?.isError === true, input,
      title, output: settled?.output ?? null, exitCode: settled?.exitCode ?? null,
    }
    // An engine announces a call many times (input started, input complete, more input): one row, the newest facts, the first time.
    const earlier = stepAt.get(id)
    if (earlier !== undefined) {
      steps[earlier] = { ...step, at: steps[earlier]!.at }
      continue
    }
    stepAt.set(id, steps.length)
    steps.push(step)
  }
  if (steps.length > LIVE_STEPS_LIMIT) steps.splice(0, steps.length - LIVE_STEPS_LIMIT)
  const open = [...steps].reverse().find((step) => !step.done)
  const words = sqlite.prepare("SELECT json_extract(payload, '$.delta') AS delta FROM run_events WHERE run_id = ? AND type = 'text-delta' AND json_valid(payload) ORDER BY seq DESC LIMIT 60").all(runId) as Array<{ delta: unknown }>
  const tail = words.reverse().map((row) => (typeof row.delta === "string" ? row.delta : "")).join("").trim()
  const started = sqlite.prepare("SELECT COALESCE(started_at, accepted_at) AS at FROM runs WHERE id = ?").get(runId) as { at: number | null } | undefined
  return {
    runId,
    live,
    startedAt: started?.at ?? null,
    eventCount: stats.n,
    lastEventAt,
    stepCount: total,
    steps,
    current: live && open ? { tool: open.tool, label: open.label, since: open.at, title: open.title } : null,
    textTail: tail ? (tail.length > TEXT_TAIL_MAX ? `…${tail.slice(-TEXT_TAIL_MAX)}` : tail) : null,
  }
}

/** The live steps of a task's current run; null when the task has no run yet. */
export function readTaskLiveSteps(taskId: string, sqlite: BetterSqlite.Database = getSqlite()): TaskLiveSteps | null {
  const task = getTask(taskId)
  if (!task) return null
  const view = getTaskExecutionView(task, sqlite)
  const runId = view.execution.currentRunId
  if (!runId) return null
  const active = view.execution.activeRunIds
  return readRunLiveSteps(sqlite, runId, active.filter((id) => id !== runId), active.length > 0)
}
