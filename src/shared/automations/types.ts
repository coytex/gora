/**
 * «Автоматизации»: agent tasks that start on a schedule or on an event. The
 * shapes the server stores and the clients show (src/main/lib/automations).
 */
import type { ScheduleSpec } from "./schedule"

export type AutomationTrigger =
  | { kind: "schedule"; schedule: ScheduleSpec }
  /** A new commit (a merge included) on the project's main branch, or on `branch`. */
  | { kind: "commit"; branch?: string | null }
  /** The project's preview stopped with an error. */
  | { kind: "preview_error" }
  /** A new file in a folder: inside the project (relative path), or an absolute path under the server's file roots. */
  | { kind: "file"; folder: string }
  /** A POST to the automation's secret address. */
  | { kind: "webhook" }

export const TRIGGER_KINDS = ["schedule", "commit", "preview_error", "file", "webhook"] as const
export type TriggerKind = (typeof TRIGGER_KINDS)[number]
/** Triggers that need a project to watch. */
export const PROJECT_TRIGGERS: ReadonlySet<TriggerKind> = new Set(["commit", "preview_error"])

export type AutomationTarget =
  | { kind: "hub" }
  /** `chat`: «новый чат каждый раз» or «один чат» (one chat of the project keeps every run). */
  | { kind: "project"; projectId: string; chat: "new" | "single" }

export interface AutomationEngine {
  /** null = the engine from Settings → Модели. */
  provider: string | null
  model: string | null
  effort: string | null
}

export interface AutomationDelivery { desktop: boolean; mobile: boolean }

export type AutomationStatus = "active" | "paused"
export type AutomationRunStatus = "running" | "done" | "failed" | "cancelled"
/** Why a run started. `catchup`: a time missed while the server was down, run once. */
export type AutomationRunReason = "schedule" | "catchup" | "event" | "manual"

export interface AutomationView {
  id: string
  name: string
  prompt: string
  target: AutomationTarget
  /** The project's name, when it still exists. */
  projectName: string | null
  engine: AutomationEngine
  trigger: AutomationTrigger
  timeZone: string
  delivery: AutomationDelivery
  status: AutomationStatus
  /** Why it paused itself: the daily cap it hit; null when the owner paused it or it is active. */
  pausedReason: { kind: "daily-cap"; count: number } | null
  /** Safety cap: scheduled and event runs in 24 hours; past it the automation pauses itself. */
  maxRunsPerDay: number
  nextRunAt: number | null
  lastRunAt: number | null
  lastStatus: AutomationRunStatus | null
  /** A run of it is in progress. */
  running: boolean
  templateId: string | null
  /** Webhook trigger: whether an address exists, and its last characters (the token itself is shown once). */
  webhook: { set: boolean; hint: string | null } | null
  createdAt: number
  updatedAt: number
}

export interface AutomationRunView {
  id: string
  automationId: string
  reason: AutomationRunReason
  status: AutomationRunStatus
  startedAt: number
  finishedAt: number | null
  durationMs: number | null
  /** Where it ran: open this chat to read the result. */
  chatId: string | null
  subChatId: string | null
  projectId: string | null
  provider: string | null
  model: string | null
  /** One line: the start of the agent's answer, or why it failed. */
  result: string | null
}

/** A finished run the owner asked to be told about (the desktop notifier's feed). */
export interface AutomationFinishedItem {
  runId: string
  automationId: string
  name: string
  status: AutomationRunStatus
  finishedAt: number
  result: string | null
  chatId: string | null
  projectId: string | null
}

/**
 * Projects where an automation runs only when the owner created it there on
 * purpose (confirmed in the form): a long unattended run lives there and a
 * scheduled turn must never land in it by accident. `GORA_AUTOMATION_PROTECTED`
 * (comma-separated project ids) adds more on the server.
 */
export const PROTECTED_AUTOMATION_PROJECTS: readonly string[] = ["mth9t2gnhgzij0jx"]

/** The default daily cap, and the most the owner may set. */
export const AUTOMATION_DAILY_RUNS = 24
export const AUTOMATION_DAILY_RUNS_MAX = 500
export const AUTOMATION_NAME_MAX = 120
export const AUTOMATION_PROMPT_MAX = 10_000
/** At most this many automation runs at once; the rest wait for the next tick. */
export const AUTOMATION_CONCURRENCY = 2
/** The address a webhook is posted to, after the server's own address. */
export const AUTOMATION_HOOK_PREFIX = "/hooks/automations"
