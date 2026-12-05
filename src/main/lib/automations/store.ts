/**
 * «Автоматизации»: storage. An automation is a prompt, where it runs (the Hub
 * or a project), what starts it (a schedule or an event) and how the owner is
 * told. Lives in the profile database, so it exists where the agents run (the
 * server) and every client sees the same list. The scheduler is ./runner.ts.
 */
import { createHash, randomBytes } from "node:crypto"
import { and, asc, desc, eq, gt, inArray } from "drizzle-orm"
import { getDatabase } from "../db"
import { automationRuns, automations, projects, type Automation, type AutomationRun } from "../db/schema"
import { tm } from "../i18n"
import { nextRun, normalizeSchedule, ScheduleError, upcomingRuns } from "../../../shared/automations/schedule"
import {
  AUTOMATION_DAILY_RUNS, AUTOMATION_DAILY_RUNS_MAX, AUTOMATION_NAME_MAX, AUTOMATION_PROMPT_MAX, PROJECT_TRIGGERS, PROTECTED_AUTOMATION_PROJECTS,
  type AutomationDelivery, type AutomationEngine, type AutomationFinishedItem, type AutomationRunReason, type AutomationRunStatus,
  type AutomationRunView, type AutomationStatus, type AutomationTarget, type AutomationTrigger, type AutomationView,
} from "../../../shared/automations/types"
import { isTimeZone } from "../../../shared/wall-clock"

type Db = ReturnType<typeof getDatabase>

export class AutomationError extends Error {
  constructor(readonly code: "NOT_FOUND" | "BAD_REQUEST" | "FORBIDDEN" | "CONFLICT", message: string, readonly reason?: string) { super(message); this.name = "AutomationError" }
}

export interface AutomationInput {
  name: string
  prompt: string
  target: AutomationTarget
  trigger: AutomationTrigger
  engine?: Partial<AutomationEngine> | null
  timeZone?: string | null
  delivery?: Partial<AutomationDelivery> | null
  status?: AutomationStatus
  templateId?: string | null
  /** Safety cap on scheduled and event runs in 24 hours (default AUTOMATION_DAILY_RUNS). */
  maxRunsPerDay?: number | null
  /** The owner's «да, именно в этом проекте» for a protected project. */
  confirmProtected?: boolean
}

const RESULT_MAX = 240

/** Project ids where an automation needs the owner's explicit confirmation. */
export function protectedProjectIds(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const extra = (env.GORA_AUTOMATION_PROTECTED ?? "").split(",").map((id) => id.trim()).filter(Boolean)
  return new Set([...PROTECTED_AUTOMATION_PROJECTS, ...extra])
}

export const hashWebhookToken = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex")

/** One line for the history: whitespace folded, cut to a readable length. */
export function resultLine(text: string | null | undefined): string | null {
  const line = (text ?? "").replace(/\s+/g, " ").trim()
  if (!line) return null
  return line.length > RESULT_MAX ? `${line.slice(0, RESULT_MAX - 1).trimEnd()}…` : line
}

/** `paused_reason` of an automation that stopped itself on its daily cap. */
export const dailyCapReason = (count: number): string => `daily-cap:${count}`
export function parsePausedReason(raw: string | null): { kind: "daily-cap"; count: number } | null {
  const m = /^daily-cap:(\d+)$/.exec(raw ?? "")
  return m ? { kind: "daily-cap", count: Number(m[1]) } : null
}

export function parseTrigger(row: Pick<Automation, "trigger">): AutomationTrigger {
  return JSON.parse(row.trigger) as AutomationTrigger
}

function cleanTrigger(trigger: AutomationTrigger, target: AutomationTarget): AutomationTrigger {
  if (PROJECT_TRIGGERS.has(trigger.kind) && target.kind !== "project") throw new AutomationError("BAD_REQUEST", tm("automations.errors.needsProject"), "needs-project")
  switch (trigger.kind) {
    case "schedule":
      try { return { kind: "schedule", schedule: normalizeSchedule(trigger.schedule) } } catch (error) {
        if (error instanceof ScheduleError) throw new AutomationError("BAD_REQUEST", tm(`automations.errors.schedule.${error.code}`), `schedule-${error.code}`)
        throw error
      }
    case "commit": {
      const branch = trigger.branch?.trim() || null
      if (branch && !/^[\w./-]{1,200}$/.test(branch)) throw new AutomationError("BAD_REQUEST", tm("automations.errors.branch"), "branch")
      return { kind: "commit", branch }
    }
    case "preview_error": return { kind: "preview_error" }
    case "file": {
      const folder = trigger.folder.trim()
      if (!folder || folder.length > 1000 || folder.includes("\0")) throw new AutomationError("BAD_REQUEST", tm("automations.errors.folder"), "folder")
      // In a project the folder is relative to it; for the Hub it is an absolute path under the server's file roots.
      const absolute = folder.startsWith("/")
      if (target.kind === "project" ? absolute || folder.split("/").includes("..") : !absolute) throw new AutomationError("BAD_REQUEST", tm("automations.errors.folder"), "folder")
      return { kind: "file", folder: folder.replace(/\/+$/, "") || "/" }
    }
    case "webhook": return { kind: "webhook" }
    default: throw new AutomationError("BAD_REQUEST", tm("automations.errors.trigger"), "trigger")
  }
}

export function createAutomationStore(database: () => Db = getDatabase, now: () => number = Date.now) {
  const row = (id: string): Automation => {
    const found = database().select().from(automations).where(eq(automations.id, id)).get()
    if (!found) throw new AutomationError("NOT_FOUND", tm("automations.errors.notFound"))
    return found
  }

  const runningIds = (): Set<string> => new Set(
    database().select({ id: automationRuns.automationId }).from(automationRuns).where(eq(automationRuns.status, "running")).all().map((r) => r.id),
  )

  const view = (a: Automation, names: Map<string, string>, running: Set<string>): AutomationView => {
    const trigger = parseTrigger(a)
    return {
      id: a.id, name: a.name, prompt: a.prompt,
      target: a.targetKind === "project" && a.projectId ? { kind: "project", projectId: a.projectId, chat: a.chatMode === "single" ? "single" : "new" } : { kind: "hub" },
      projectName: a.projectId ? names.get(a.projectId) ?? null : null,
      engine: { provider: a.provider, model: a.model, effort: a.effort },
      trigger, timeZone: a.timeZone,
      delivery: { desktop: a.notifyDesktop, mobile: a.notifyMobile },
      status: a.status === "paused" ? "paused" : "active",
      pausedReason: a.status === "paused" ? parsePausedReason(a.pausedReason) : null,
      maxRunsPerDay: a.maxRunsPerDay,
      nextRunAt: a.nextRunAt?.getTime() ?? null,
      lastRunAt: a.lastRunAt?.getTime() ?? null,
      lastStatus: (a.lastStatus as AutomationRunStatus | null) ?? null,
      running: running.has(a.id),
      templateId: a.templateId,
      webhook: trigger.kind === "webhook" ? { set: Boolean(a.webhookTokenHash), hint: a.webhookTokenHint } : null,
      createdAt: a.createdAt.getTime(), updatedAt: a.updatedAt.getTime(),
    }
  }

  const projectNames = (ids: string[]): Map<string, string> => {
    if (!ids.length) return new Map()
    return new Map(database().select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, ids)).all().map((p) => [p.id, p.name]))
  }

  const views = (rows: Automation[]): AutomationView[] => {
    const names = projectNames([...new Set(rows.map((a) => a.projectId).filter((id): id is string => Boolean(id)))])
    const running = runningIds()
    return rows.map((a) => view(a, names, running))
  }

  const runView = (r: AutomationRun): AutomationRunView => ({
    id: r.id, automationId: r.automationId, reason: r.reason as AutomationRunReason, status: r.status as AutomationRunStatus,
    startedAt: r.startedAt.getTime(), finishedAt: r.finishedAt?.getTime() ?? null,
    durationMs: r.finishedAt ? Math.max(0, r.finishedAt.getTime() - r.startedAt.getTime()) : null,
    chatId: r.chatId, subChatId: r.subChatId, projectId: r.projectId, provider: r.provider, model: r.model, result: r.result,
  })

  /** Checks shared by create and update; returns the columns they set. */
  const columns = (input: AutomationInput, previous: Automation | null) => {
    const name = input.name.trim()
    if (!name || name.length > AUTOMATION_NAME_MAX) throw new AutomationError("BAD_REQUEST", tm("automations.errors.name"), "name")
    const prompt = input.prompt.trim()
    if (!prompt || prompt.length > AUTOMATION_PROMPT_MAX) throw new AutomationError("BAD_REQUEST", tm("automations.errors.prompt"), "prompt")
    const target = input.target
    let protectedOk = false
    if (target.kind === "project") {
      const project = database().select({ id: projects.id }).from(projects).where(eq(projects.id, target.projectId)).get()
      if (!project) throw new AutomationError("BAD_REQUEST", tm("automations.errors.project"), "project")
      if (protectedProjectIds().has(target.projectId)) {
        // Already confirmed for this very project: an edit of other fields keeps it.
        const kept = previous?.projectId === target.projectId && previous.protectedOk
        if (!kept && input.confirmProtected !== true) throw new AutomationError("FORBIDDEN", tm("automations.errors.protected"), "protected")
        protectedOk = true
      }
    }
    const trigger = cleanTrigger(input.trigger, target)
    const timeZone = input.timeZone ?? previous?.timeZone ?? "UTC"
    if (!isTimeZone(timeZone)) throw new AutomationError("BAD_REQUEST", tm("automations.errors.timeZone"), "time-zone")
    const status: AutomationStatus = input.status ?? (previous?.status === "paused" ? "paused" : "active")
    const maxRunsPerDay = input.maxRunsPerDay ?? previous?.maxRunsPerDay ?? AUTOMATION_DAILY_RUNS
    if (!Number.isInteger(maxRunsPerDay) || maxRunsPerDay < 1 || maxRunsPerDay > AUTOMATION_DAILY_RUNS_MAX) throw new AutomationError("BAD_REQUEST", tm("automations.errors.dailyCap", { max: AUTOMATION_DAILY_RUNS_MAX }), "daily-cap")
    // A schedule that by itself runs more often than the cap would pause on its first day: say so now.
    if (trigger.kind === "schedule" && upcomingRuns(trigger.schedule, timeZone, now(), maxRunsPerDay + 1).filter((at) => at <= now() + DAY_MS).length > maxRunsPerDay) {
      throw new AutomationError("BAD_REQUEST", tm("automations.errors.scheduleOverCap", { count: maxRunsPerDay }), "schedule-over-cap")
    }
    const sameTarget = previous !== null && previous.targetKind === target.kind && previous.projectId === (target.kind === "project" ? target.projectId : null)
    const sameTrigger = previous !== null && previous.trigger === JSON.stringify(trigger)
    return {
      name, prompt,
      targetKind: target.kind,
      projectId: target.kind === "project" ? target.projectId : null,
      chatMode: target.kind === "project" ? target.chat : "new",
      // Another project (or the Hub): the old single chat is not this automation's chat any more.
      chatId: sameTarget && target.kind === "project" && target.chat === "single" ? previous!.chatId : null,
      provider: input.engine?.provider?.trim() || null,
      model: input.engine?.provider ? input.engine.model?.trim() || null : null,
      effort: input.engine?.provider ? input.engine.effort?.trim() || null : null,
      triggerKind: trigger.kind,
      trigger: JSON.stringify(trigger),
      // What an event trigger saw belongs to that trigger on that target.
      triggerState: sameTarget && sameTrigger ? previous!.triggerState : null,
      timeZone,
      notifyDesktop: input.delivery?.desktop ?? previous?.notifyDesktop ?? true,
      notifyMobile: input.delivery?.mobile ?? previous?.notifyMobile ?? true,
      status,
      // Saved as active, or by the owner as paused: a self-pause is over either way unless nothing about the status changed.
      pausedReason: status === "paused" && previous?.status === "paused" ? previous.pausedReason : null,
      maxRunsPerDay,
      nextRunAt: status === "active" && trigger.kind === "schedule" ? toDate(nextRun(trigger.schedule, timeZone, now())) : null,
      // A webhook address belongs to the webhook trigger only.
      ...(trigger.kind === "webhook" ? {} : { webhookTokenHash: null, webhookTokenHint: null }),
      protectedOk,
      templateId: input.templateId ?? previous?.templateId ?? null,
      updatedAt: new Date(now()),
    }
  }

  return {
    row,
    get: (id: string): AutomationView => views([row(id)])[0]!,

    list(filter: { projectId?: string | null } = {}): AutomationView[] {
      const rows = database().select().from(automations)
        .where(filter.projectId ? eq(automations.projectId, filter.projectId) : undefined)
        .orderBy(asc(automations.createdAt)).all()
      return views(rows)
    },

    create(input: AutomationInput): AutomationView {
      const created = database().insert(automations).values({ ...columns(input, null), createdAt: new Date(now()) }).returning().get()
      return views([created])[0]!
    },

    update(id: string, input: AutomationInput): AutomationView {
      const previous = row(id)
      const updated = database().update(automations).set(columns(input, previous)).where(eq(automations.id, id)).returning().get()
      return views([updated])[0]!
    },

    /** Pause or resume. Resuming schedules the next time after now: the paused stretch is not caught up. */
    setStatus(id: string, status: AutomationStatus): AutomationView {
      const current = row(id)
      const trigger = parseTrigger(current)
      const nextRunAt = status === "active" && trigger.kind === "schedule" ? toDate(nextRun(trigger.schedule, current.timeZone, now())) : null
      // An event trigger starts from what is there now, not from what it saw before the pause.
      const updated = database().update(automations).set({ status, nextRunAt, triggerState: null, pausedReason: null, updatedAt: new Date(now()) }).where(eq(automations.id, id)).returning().get()
      return views([updated])[0]!
    },

    delete(id: string): { deleted: boolean } {
      return { deleted: database().delete(automations).where(eq(automations.id, id)).run().changes > 0 }
    },

    /** A new secret address for a webhook automation. The token is returned once; only its hash is stored. */
    rotateWebhook(id: string): { token: string; hint: string } {
      const current = row(id)
      if (current.triggerKind !== "webhook") throw new AutomationError("BAD_REQUEST", tm("automations.errors.notWebhook"), "not-webhook")
      const token = `gwh_${randomBytes(32).toString("base64url")}`
      const hint = token.slice(-4)
      database().update(automations).set({ webhookTokenHash: hashWebhookToken(token), webhookTokenHint: hint, updatedAt: new Date(now()) }).where(eq(automations.id, id)).run()
      return { token, hint }
    },

    revokeWebhook(id: string): AutomationView {
      row(id)
      const updated = database().update(automations).set({ webhookTokenHash: null, webhookTokenHint: null, updatedAt: new Date(now()) }).where(eq(automations.id, id)).returning().get()
      return views([updated])[0]!
    },

    /** The automation a presented webhook token belongs to (looked up by its hash), or null. */
    findByWebhookToken(token: string): Automation | null {
      if (!token || token.length > 200) return null
      return database().select().from(automations).where(eq(automations.webhookTokenHash, hashWebhookToken(token))).get() ?? null
    },

    runs(automationId: string, limit = 30): AutomationRunView[] {
      return database().select().from(automationRuns).where(eq(automationRuns.automationId, automationId))
        .orderBy(desc(automationRuns.startedAt)).limit(Math.min(Math.max(limit, 1), 200)).all().map(runView)
    },

    /** Finished runs the owner wants a desktop notification for, newest last. */
    finishedSince(since: number): AutomationFinishedItem[] {
      return database().select({ run: automationRuns, name: automations.name }).from(automationRuns)
        .innerJoin(automations, eq(automations.id, automationRuns.automationId))
        .where(and(eq(automationRuns.notifyDesktop, true), gt(automationRuns.finishedAt, new Date(since))))
        .orderBy(asc(automationRuns.finishedAt)).limit(50).all()
        .map(({ run, name }) => ({
          runId: run.id, automationId: run.automationId, name, status: run.status as AutomationRunStatus,
          finishedAt: run.finishedAt!.getTime(), result: run.result, chatId: run.chatId, projectId: run.projectId,
        }))
    },

    runView,
  }
}

const DAY_MS = 86_400_000
const toDate = (ms: number | null): Date | null => (ms === null ? null : new Date(ms))

export type AutomationStore = ReturnType<typeof createAutomationStore>
let shared: AutomationStore | null = null
export const getAutomationStore = () => (shared ??= createAutomationStore())
