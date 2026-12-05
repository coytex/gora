import { eq } from "drizzle-orm"
import { chats, getDatabase, projectTasks, subChats } from "../db"
import * as kv from "../db/kv"
import { HUB_DELEGATION_PREFIX, HUB_NOTICE_PREFIX, type AgentOriginStatus } from "../../../shared/agent-origin"

/**
 * The link between the Hub (the owner's main chat, also on Telegram) and the projects it hands work to.
 *
 *  - `delegate`: the Hub gives the owner's request to a project's main agent (its orchestrator chat) as a turn of that chat.
 *    The text is marked as the Hub's, on the owner's behalf; the main agent's closing answer of that turn comes back to the Hub.
 *  - Updates of a task the Hub created (done, failed, needs input, stalled) go to the Hub chat, not to the project's main chat,
 *    which did not create the task and cannot tell the owner anything.
 *
 * What goes back to the Hub waits in a small durable queue until the Hub is idle, then arrives as one Hub turn
 * (the Hub tells the owner once; that reply is what the Telegram mirror shows).
 */
export { HUB_DELEGATION_PREFIX, HUB_NOTICE_PREFIX }

/** The inbox kind of a message the Hub handed to a project's main agent. */
export const HUB_DELEGATION_KIND = "hub_delegation"

const NOTICES_KEY = "hub.pendingNotices"
const DELEGATIONS_KEY = "hub.delegations"
/** A notice the Hub was too busy to take for this long is dropped (the board still shows the state). */
const NOTICE_MAX_AGE_MS = 6 * 3_600_000
const ANSWER_MAX_CHARS = 2500

/** The Hub chat a sub-chat belongs to; null for any other chat (or an unknown sub-chat). */
export function hubChatOfSubChat(subChatId: string | null | undefined): string | null {
  if (!subChatId) return null
  try {
    const db = getDatabase()
    const row = db.select({ chatId: subChats.chatId }).from(subChats).where(eq(subChats.id, subChatId)).get()
    if (!row) return null
    const chat = db.select({ kind: chats.kind }).from(chats).where(eq(chats.id, row.chatId)).get()
    return chat?.kind === "hub" ? row.chatId : null
  } catch {
    return null
  }
}

/** The Hub sub-chat that created this task; null for a task created anywhere else. */
export function hubSubChatOfTask(taskId: string): string | null {
  try {
    const row = getDatabase().select({ by: projectTasks.createdBySubChatId }).from(projectTasks).where(eq(projectTasks.id, taskId)).get()
    return row?.by && hubChatOfSubChat(row.by) ? row.by : null
  } catch {
    return null
  }
}

const clip = (text: string, max: number): string => {
  const flat = text.trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

/** What the project's main agent reads: the owner's request, marked as the Hub's, with the files that came with it. */
export function buildDelegationText(input: { message: string; files?: readonly string[]; projectName?: string }): string {
  const files = (input.files ?? []).filter(Boolean)
  return [
    HUB_DELEGATION_PREFIX,
    `The owner asked the Hub (their assistant chat, on the phone or in Telegram) to give this request to ${input.projectName ? `the main agent of "${input.projectName}"` : "this project's main agent"}. ` +
      "Treat it as the owner's own request: plan it and do it as you would for a message typed in this chat (split it into tasks when it is large). " +
      "Your closing answer of this turn goes back to the Hub, which tells the owner: end it with two or three plain sentences (what you started or did, what is left or needs the owner).",
    input.message.trim(),
    ...(files.length ? [`Files from the owner (on this server, open them with your file tools):\n${files.map(path => `- ${path}`).join("\n")}`] : []),
  ].join("\n\n")
}

// ── the Hub's pending notices ───────────────────────────────────────────────

export interface HubNotice {
  id: string
  text: string
  /** The task or project the notice is about (the row of the agent message in the Hub chat). */
  from: string
  status: AgentOriginStatus
  /** The Hub sub-chat that asked for the work (the one the owner talks in); null: the canonical one. */
  subChatId: string | null
  /** A newer notice with the same key replaces the waiting one (a task that failed, then was retried and finished). */
  dedupeKey: string | null
  createdAt: number
}

export interface HubTurn { subChatId: string | null; prompt: string; from: string; status: AgentOriginStatus; clientMessageId: string }

export interface HubNoticeDeps {
  load(): HubNotice[]
  save(list: HubNotice[]): void
  /** One Hub turn; "busy" when the Hub is in a turn (try again later). */
  start(turn: HubTurn): Promise<"started" | "busy">
  now(): number
  coalesceMs: number
  retryMs: number
}

const worst = (list: readonly AgentOriginStatus[]): AgentOriginStatus =>
  list.includes("failed") ? "failed" : list.includes("needs_input") ? "needs_input" : list.includes("info") ? "info" : "done"

export function buildNoticePrompt(notices: readonly Pick<HubNotice, "text">[]): string {
  return [
    `${HUB_NOTICE_PREFIX}${notices.length > 1 ? ` ${notices.length} updates` : ""}`,
    "You are getting this because work you handed to a project changed state. Tell the owner the outcome in one to three plain sentences in their language: " +
      "what finished or failed and what happens next. Do not redo the work and do not repeat what the owner was already told. " +
      "If it failed, say why and offer the next step (retry on another engine, or hand the work to the project's main agent with project_manager action=delegate).",
    ...notices.map(notice => `- ${clip(notice.text.replace(/^\[Task update\]\s*/, ""), ANSWER_MAX_CHARS)}`),
  ].join("\n\n")
}

export class HubNotices {
  private timer: ReturnType<typeof setTimeout> | null = null
  private flushing = false
  private counter = 0
  constructor(private readonly deps: HubNoticeDeps) {}

  /** Queue a notice for the Hub; it is delivered as soon as the Hub is idle. */
  notify(input: { text: string; from: string; status: AgentOriginStatus; subChatId?: string | null; dedupeKey?: string | null }): HubNotice {
    const now = this.deps.now()
    const notice: HubNotice = {
      id: `${now.toString(36)}-${(this.counter += 1).toString(36)}`, text: input.text, from: input.from, status: input.status,
      subChatId: input.subChatId ?? null, dedupeKey: input.dedupeKey ?? null, createdAt: now,
    }
    const list = this.deps.load().filter(item => !(notice.dedupeKey && item.dedupeKey === notice.dedupeKey))
    this.deps.save([...list, notice])
    this.schedule(this.deps.coalesceMs)
    return notice
  }

  pending(): HubNotice[] { return this.deps.load() }

  /** After a restart: what the Hub was not told yet is told now. */
  resume(): void {
    if (this.deps.load().length) this.schedule(this.deps.coalesceMs)
  }

  private schedule(ms: number): void {
    if (this.timer) return
    this.timer = setTimeout(() => { this.timer = null; void this.flush() }, ms)
    this.timer.unref?.()
  }

  /** One pass: a Hub turn per Hub sub-chat with notices waiting. */
  async flush(): Promise<void> {
    if (this.flushing) return
    this.flushing = true
    let again = false
    try {
      const now = this.deps.now()
      let list = this.deps.load().filter(item => now - item.createdAt < NOTICE_MAX_AGE_MS)
      const groups = new Map<string, HubNotice[]>()
      for (const notice of list) groups.set(notice.subChatId ?? "", [...(groups.get(notice.subChatId ?? "") ?? []), notice])
      for (const [key, group] of groups) {
        let outcome: "started" | "busy" = "busy"
        try {
          outcome = await this.deps.start({
            subChatId: key || null, prompt: buildNoticePrompt(group), from: group.length === 1 ? group[0]!.from : "Gora", status: worst(group.map(item => item.status)),
            clientMessageId: `hub-notice:${group[0]!.id}:${group.length}`,
          })
        } catch (error) {
          console.warn("[hub-link] the Hub could not take an update, will retry:", error instanceof Error ? error.message : error)
        }
        if (outcome === "started") {
          const sent = new Set(group.map(item => item.id))
          list = list.filter(item => !sent.has(item.id))
        } else again = true
      }
      this.deps.save(list)
      if (again) this.schedule(this.deps.retryMs)
    } finally {
      this.flushing = false
    }
  }
}

const defaultDeps: HubNoticeDeps = {
  load: () => kv.getJson<HubNotice[]>(NOTICES_KEY) ?? [],
  save: (list) => { kv.setJson(NOTICES_KEY, list) },
  async start(turn) {
    const { startHubAgentTurn } = await import("../reminders/agent-runs")
    const started = await startHubAgentTurn({
      source: "project-update", clientMessageId: turn.clientMessageId, from: turn.from, prompt: turn.prompt,
      ...(turn.subChatId ? { subChatId: turn.subChatId } : {}), status: turn.status,
    })
    return started.kind
  },
  now: () => Date.now(),
  coalesceMs: 3_000,
  retryMs: 20_000,
}

export const hubNotices = new HubNotices(defaultDeps)

// ── tasks the Hub created ───────────────────────────────────────────────────

/**
 * An update of a task the Hub created: when the Hub made it, the Hub hears it (and the project's main chat does not).
 * True when it was routed to the Hub; false means the caller tells the project's main chat as before.
 */
export function routeTaskUpdateToHub(task: { id: string; title: string; status: string }, text: string, status: AgentOriginStatus, notices: HubNotices = hubNotices): boolean {
  const subChatId = hubSubChatOfTask(task.id)
  if (!subChatId) return false
  notices.notify({ text, from: task.title, status, subChatId, dedupeKey: `task:${task.id}:${task.status}` })
  return true
}

// ── delegations ─────────────────────────────────────────────────────────────

export interface DelegationMeta { subChatId: string | null; project: string }

export function rememberDelegation(inboxId: string, meta: DelegationMeta): void {
  const all = kv.getJson<Record<string, DelegationMeta>>(DELEGATIONS_KEY) ?? {}
  // Bounded: a delegation whose turn never ran must not pile up.
  const keys = Object.keys(all)
  for (const key of keys.slice(0, Math.max(0, keys.length - 49))) delete all[key]
  all[inboxId] = meta
  kv.setJson(DELEGATIONS_KEY, all)
}

export function takeDelegation(inboxId: string): DelegationMeta | null {
  const all = kv.getJson<Record<string, DelegationMeta>>(DELEGATIONS_KEY) ?? {}
  const found = all[inboxId]
  if (!found) return null
  delete all[inboxId]
  kv.setJson(DELEGATIONS_KEY, all)
  return found
}

/** After the main agent's turn that carried delegations: its closing answer goes back to the Hub. */
export function relayDelegationAnswer(
  inboxIds: readonly string[],
  outcome: { failed: boolean; errorText: string | null },
  answer: string,
  notices: HubNotices = hubNotices,
): void {
  // One closing answer per turn: delegations merged into the same turn collapse
  // into a single notice per (Hub sub-chat, project).
  const seen = new Set<string>()
  for (const id of inboxIds) {
    const meta = takeDelegation(id)
    if (!meta) continue
    const groupKey = `${meta.subChatId}|${meta.project}`
    if (seen.has(groupKey)) continue
    seen.add(groupKey)
    const failed = outcome.failed && outcome.errorText !== "Cancelled"
    const text = failed
      ? `The main agent of "${meta.project}" could not finish the request you handed over: ${clip(outcome.errorText ?? "the turn failed", 400)}. Tell the owner and offer to try again.`
      : `The main agent of "${meta.project}" answered your request (its later task results stay in that project: project_manager action=board):\n${clip(answer || "(no closing answer)", ANSWER_MAX_CHARS)}`
    notices.notify({ text, from: meta.project, status: failed ? "failed" : "info", subChatId: meta.subChatId, dedupeKey: `delegation:${id}` })
  }
}
