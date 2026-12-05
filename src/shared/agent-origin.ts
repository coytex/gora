import { z } from "zod"

/**
 * Who wrote a chat message when it was not the owner: another agent or Gora itself
 * (a task's report to the project's main chat, a correction sent down to a task, a
 * scheduled wake-up). The server stamps `message.metadata.origin` on the stored user
 * message; the prompt the model sees is unchanged. Messages stored before the marker
 * existed are recognised by their text prefixes (`detectAgentMessage`). Both the
 * renderer and the server use this one module, so the two never disagree.
 */

export const AGENT_ORIGIN_STATUSES = ["done", "failed", "needs_input", "info"] as const
export type AgentOriginStatus = (typeof AGENT_ORIGIN_STATUSES)[number]

export const agentOriginSchema = z.object({
  kind: z.literal("agent"),
  from: z.string().max(300).optional(),
  taskId: z.string().max(200).optional(),
  status: z.enum(AGENT_ORIGIN_STATUSES).optional(),
})
export type AgentOrigin = z.infer<typeof agentOriginSchema>

export type AgentMessageKind = "task-update" | "correction" | "brief" | "wake" | "relay" | "notice" | "message"

export interface AgentMessageInfo {
  origin: AgentOrigin
  kind: AgentMessageKind
  /** One line (at most `SUMMARY_MAX` characters) for the collapsed row. */
  summary: string
  /** Task updates merged into this message (1 for a single update, 0 for other kinds). */
  updates: number
  /** Per-status counts of the merged updates; only for `task-update`. */
  counts: Record<AgentOriginStatus, number>
}

export const SUMMARY_MAX = 140

const NO_COUNTS = (): Record<AgentOriginStatus, number> => ({ done: 0, failed: 0, needs_input: 0, info: 0 })

/** The marker on a message's metadata; null when absent or malformed. */
export function readAgentOrigin(metadata: unknown): AgentOrigin | null {
  const raw = (metadata as { origin?: unknown } | null | undefined)?.origin
  const parsed = agentOriginSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

/** The task statuses of `project-orchestrator/brief.ts` (`STATUS_WORDS`) mapped to the marker's four. */
export function originStatusOfTaskStatus(status: string): AgentOriginStatus {
  if (status === "done") return "done"
  if (status === "failed") return "failed"
  if (status === "needs_input" || status === "stalled") return "needs_input"
  return "info"
}

function statusOfWords(words: string): AgentOriginStatus {
  const w = words.trim().toLowerCase()
  if (w.startsWith("done")) return "done"
  if (w.startsWith("failed")) return "failed"
  if (w.startsWith("needs input") || w.startsWith("stalled")) return "needs_input"
  return "info"
}

function oneLine(text: string, max = SUMMARY_MAX): string {
  const flat = text.replace(/[`*_#>]+/g, "").replace(/\s+/g, " ").trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

const TASK_UPDATE = "[Task update]"
// i18n-ignore: patterns over what agents write, not UI
const SINGLE_UPDATE = /^"(.+)"\s+\(([^,)\s]+)(?:,[^)]*)?\)\s+is\s+(.+?)\.?\s*$/
const MULTI_HEADER = /^\[Task update\]\s+(\d+)\s+task updates:/
// i18n-ignore: pattern over the text Gora's server writes for an agent that sent no report, not UI
const NO_REPORT_LEAD = /^The agent did not call task_report\b/i
const CORRECTION = "[Correction from the project's main chat"
// i18n-ignore: patterns over what agents write, not UI
const WAKE = /^Запланированное задание «(.+?)»:\s*([\s\S]*)$/
// i18n-ignore: patterns over what agents write, not UI
const RELAY = /^(?:Сообщение от лида|Message from the lead)/i
const BRIEF = /^# (.+)\n+## Objective\b/
const NOTICE = /^\[Gora\b/
/** The Hub hands the owner's request to a project main chat, and a project reports back to the Hub (project-orchestrator/hub-link.ts). */
export const HUB_DELEGATION_PREFIX = "[From the Hub, on behalf of the owner]"
export const HUB_NOTICE_PREFIX = "[Project update for the Hub]"

function firstLine(text: string): string {
  return text.split("\n").find((line) => line.trim())?.trim() ?? ""
}

function taskUpdateInfo(text: string): AgentMessageInfo {
  const counts = NO_COUNTS()
  const multi = MULTI_HEADER.exec(text)
  const lines = (multi ? text.slice(multi[0].length) : text.slice(TASK_UPDATE.length)).split("\n").map((l) => l.trim())
  const updates: Array<{ title: string; taskId: string; status: AgentOriginStatus; words: string; at: number }> = []
  lines.forEach((line, at) => {
    const m = SINGLE_UPDATE.exec(line)
    if (m) updates.push({ title: m[1]!, taskId: m[2]!, status: statusOfWords(m[3]!), words: m[3]!, at })
  })
  for (const update of updates) counts[update.status] += 1
  const total = multi ? Math.max(Number(multi[1]), updates.length) : Math.max(updates.length, 1)
  if (!multi || updates.length === 1) {
    const only = updates[0]
    const own = only ? lines.slice(only.at + 1) : lines
    const report = own.find((line) => /^(?:Earlier report|Report)\b[^:]*:\s*\S/.test(line))
    const META_LINE = /^(?:Files changed|Tests|Next steps|Error):/
    let reportText = report ? report.slice(report.indexOf(":") + 1).trim() : ""
    // The report Gora wrote itself for an agent that sent none: its English lead-in is not a summary. The summary is
    // the agent's own last words quoted under it, or nothing.
    const noReport = NO_REPORT_LEAD.test(reportText)
    if (noReport) {
      const after = own.slice(own.indexOf(report!) + 1)
      reportText = /Its last message/i.test(reportText) ? (after.find((line) => line && !META_LINE.test(line)) ?? "") : ""
    }
    reportText = reportText.replace(/^The run failed:\s*/i, "")
    const detail = reportText || (noReport ? "" : own.find((line) => line && !META_LINE.test(line)) || "")
    return {
      origin: { kind: "agent", ...(only ? { from: only.title, taskId: only.taskId, status: only.status } : { status: "info" as const }) },
      kind: "task-update",
      summary: oneLine(detail || (noReport ? "" : only ? `is ${only.words}` : firstLine(text.slice(TASK_UPDATE.length)))),
      updates: total,
      counts: only ? counts : { ...counts, info: 1 },
    }
  }
  const status: AgentOriginStatus = counts.failed ? "failed" : counts.needs_input ? "needs_input" : counts.info ? "info" : "done"
  return {
    origin: { kind: "agent", status },
    kind: "task-update",
    summary: oneLine(updates.map((u) => u.title).join(", ")),
    updates: total,
    counts,
  }
}

/** The agent message a user-role text is, by its prefix; null for anything the owner could have typed. */
export function detectAgentMessage(text: string): AgentMessageInfo | null {
  const t = text.replace(/^\s+/, "")
  if (!t) return null
  const base = { updates: 0, counts: NO_COUNTS() }
  if (t.startsWith(TASK_UPDATE)) return taskUpdateInfo(t)
  if (t.startsWith(HUB_DELEGATION_PREFIX)) {
    const body = t.slice(HUB_DELEGATION_PREFIX.length).split("\n\n").slice(2).join("\n\n") || t.slice(HUB_DELEGATION_PREFIX.length)
    return { ...base, origin: { kind: "agent", from: "Hub", status: "info" }, kind: "relay", summary: oneLine(firstLine(body)) }
  }
  if (t.startsWith(HUB_NOTICE_PREFIX)) {
    return { ...base, origin: { kind: "agent", status: "info" }, kind: "notice", summary: oneLine(t.slice(HUB_NOTICE_PREFIX.length).split("\n").find((line) => line.trim() && !/^You are getting this/i.test(line.trim())) ?? "") }
  }
  if (t.startsWith(CORRECTION)) {
    const body = t.replace(/^\[[^\]]*\]\s*/, "")
    return { ...base, origin: { kind: "agent", status: "info" }, kind: "correction", summary: oneLine(firstLine(body)) }
  }
  const wake = WAKE.exec(t)
  if (wake) {
    return { ...base, origin: { kind: "agent", from: wake[1]!, status: "info" }, kind: "wake", summary: oneLine(firstLine(wake[2]!)) }
  }
  if (RELAY.test(t)) return { ...base, origin: { kind: "agent", status: "info" }, kind: "relay", summary: oneLine(firstLine(t)) }
  const brief = BRIEF.exec(t)
  if (brief) {
    const objective = /## Objective\s*\n+([^\n]+)/.exec(t)?.[1] ?? ""
    return { ...base, origin: { kind: "agent", from: brief[1]!, status: "info" }, kind: "brief", summary: oneLine(objective) }
  }
  if (NOTICE.test(t)) {
    return { ...base, origin: { kind: "agent", status: "info" }, kind: "notice", summary: oneLine(t.replace(/^\[[^\]]*\]\s*/, "") || firstLine(t)) }
  }
  return null
}

/**
 * What to show for a stored user message: the server's marker when there is one
 * (its fields win), otherwise the text-prefix detector. Null = an ordinary owner message.
 */
export function describeAgentMessage(message: { role?: string; metadata?: unknown }, text: string): AgentMessageInfo | null {
  if (message.role && message.role !== "user") return null
  const marker = readAgentOrigin(message.metadata)
  const detected = detectAgentMessage(text)
  if (marker) {
    const base = detected ?? { origin: marker, kind: "message" as const, summary: oneLine(firstLine(text)), updates: 0, counts: NO_COUNTS() }
    return { ...base, origin: { ...base.origin, ...marker } }
  }
  return detected
}

/** The marker for the update texts one orchestrator turn carries (read from their `[Task update]` lines). */
export function originOfTaskUpdates(updates: string[]): AgentOrigin | undefined {
  return mergeAgentOrigins(updates.map((update) => detectAgentMessage(update)?.origin ?? { kind: "agent" as const, status: "info" as const }))
}

/** One marker for several task updates merged into one orchestrator turn: the worst status wins. */
export function mergeAgentOrigins(origins: AgentOrigin[]): AgentOrigin | undefined {
  if (origins.length === 0) return undefined
  if (origins.length === 1) return origins[0]
  const has = (status: AgentOriginStatus) => origins.some((origin) => origin.status === status)
  const status: AgentOriginStatus = has("failed") ? "failed" : has("needs_input") ? "needs_input" : has("info") ? "info" : "done"
  return { kind: "agent", status }
}
