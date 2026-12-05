/**
 * «Автоматизации»: the engine. One pass (`tick`) is driven by the server's
 * scheduler timer, the one reminders' scheduled tasks already use
 * (reminders/agent-runs.ts `registerSchedulerJob`): there is no second timer.
 *
 * Schedules: an automation whose `nextRunAt` has passed starts one run and
 * moves to its first time after now, so times missed while the server was
 * down run once (reason `catchup`), never as a burst. Nothing is kept in
 * memory that a restart would lose: the due time is a column, a run in
 * progress is a row, and a row left `running` by a restart is re-attached to
 * its durable run or closed as interrupted.
 *
 * Events (a commit on the main branch, a preview error, a new file) are
 * probes read at most once a minute per automation; a webhook calls `fire`.
 * An event seen while the concurrency cap is reached is not lost and not
 * queued: the probe's state stays where it was, so a later pass starts one run
 * for everything new.
 *
 * Two brakes keep an automation from feeding itself. When a run of an event
 * automation ends, its probe is read again and the state stored WITHOUT firing:
 * what the run itself committed or wrote (it works in the project's folder) is
 * the new baseline, not news. The price is that a change made by someone else
 * during that run is taken into the baseline too. And every automation has a
 * daily cap (`maxRunsPerDay`): past it the automation pauses itself and says
 * why, so nothing can burn provider limits in a loop.
 *
 * An automation is claimed in memory before anything is awaited, so a tick, a
 * webhook and «Запустить сейчас» that overlap start one run, and the claims
 * count toward the concurrency cap.
 *
 * Everything outside the database comes in as `deps` (how a turn starts, the
 * probes, the notification), so the engine runs in tests with fakes.
 */
import { and, asc, eq, gt, inArray, isNotNull, lte, ne } from "drizzle-orm"
import { getDatabase } from "../db"
import { automationRuns, automations, type Automation, type AutomationRun } from "../db/schema"
import { tm } from "../i18n"
import { nextRun } from "../../../shared/automations/schedule"
import { AUTOMATION_CONCURRENCY, type AutomationRunReason, type AutomationRunStatus, type AutomationRunView, type AutomationTrigger } from "../../../shared/automations/types"
import { AutomationError, createAutomationStore, dailyCapReason, parseTrigger, protectedProjectIds, resultLine } from "./store"

type Db = ReturnType<typeof getDatabase>

export interface RunOutcome { status: Exclude<AutomationRunStatus, "running">; result: string | null }

export interface StartedRun {
  chatId: string
  subChatId: string
  projectId: string | null
  /** The durable run (runs.id), for re-attaching after a restart. */
  runId: string | null
  /** What it actually runs on (after limit-aware routing). */
  provider: string | null
  model: string | null
  done: Promise<RunOutcome>
  /** Stop the turn: its automation was deleted while it was starting. */
  cancel?: () => void
}

export interface StartRequest {
  automation: Automation
  reason: AutomationRunReason
  /** The automation's prompt plus what the event brought (commits, file names, a webhook body). */
  prompt: string
  /** Stable per occurrence: a retry after a crash reattaches instead of running again. */
  occurrence: string
}

/** "busy": the chat it runs in is in a turn a new one would supersede; the next pass tries again. */
export type StartRun = (request: StartRequest) => Promise<{ kind: "started"; run: StartedRun } | { kind: "busy" }>

/** What an event probe saw: the state to remember, and whether it is news (with words for the prompt). */
export interface ProbeResult { state: unknown; fire: boolean; context?: string }
/** null: nothing can be read now (project gone, folder missing); the next pass tries again. */
export type Probe = (automation: Automation, trigger: AutomationTrigger, previous: unknown) => Promise<ProbeResult | null>

export interface FinishedNotice { automation: Automation; run: AutomationRunView }

export interface AutomationRunnerDeps {
  database?: () => Db
  now?: () => number
  start: StartRun
  probes?: Partial<Record<"commit" | "preview_error" | "file", Probe>>
  /** A run left `running` by a restart: its outcome when the durable run still exists, else null. */
  reattach?: (run: AutomationRun) => Promise<RunOutcome> | null
  /** A run ended: mobile wake-up and the change event (desktop notifications read the finished feed). */
  onFinished?: (notice: FinishedNotice) => void
  onChanged?: () => void
  concurrency?: number
  /** Least time between two probes of one automation (default 60 s). */
  probeIntervalMs?: number
  /** Least time between two webhook starts of one automation (default 30 s). */
  webhookIntervalMs?: number
  /** A due time older than this ran late because the server was down: `catchup` (default 10 min). */
  catchupMs?: number
}

export type FireResult = "started" | "busy" | "paused" | "failed"
type LaunchResult = "started" | "busy" | "failed" | "capped"

const EVENT_KINDS = ["commit", "preview_error", "file"] as const
type EventProbeKind = (typeof EVENT_KINDS)[number]
const DAY_MS = 86_400_000
/** The daily window is a little short of 24 h, so an hourly schedule's run of «this time yesterday» never counts by a few seconds. */
const CAP_WINDOW_MS = DAY_MS - 10 * 60_000

export function createAutomationRunner(deps: AutomationRunnerDeps) {
  const database = deps.database ?? getDatabase
  const now = deps.now ?? Date.now
  const store = createAutomationStore(database, now)
  const cap = deps.concurrency ?? AUTOMATION_CONCURRENCY
  const probeInterval = deps.probeIntervalMs ?? 60_000
  const webhookInterval = deps.webhookIntervalMs ?? 30_000
  const catchupMs = deps.catchupMs ?? 10 * 60_000
  const probedAt = new Map<string, number>()
  const hookedAt = new Map<string, number>()
  /** Rows this process is waiting on. */
  const tracked = new Set<string>()
  /** Automations a start is in flight for: claimed before the first await, released when the start settled. */
  const launching = new Set<string>()
  let recovered = false

  const running = (): AutomationRun[] => database().select().from(automationRuns).where(eq(automationRuns.status, "running")).all()
  const isRunning = (automationId: string) => launching.has(automationId) || running().some((r) => r.automationId === automationId)
  /** Runs in progress plus starts in flight: what the concurrency cap counts. */
  const load = () => running().length + launching.size
  /** Take the automation for one start. No await between the check and the claim: overlapping callers cannot both win. */
  const claim = (automationId: string): boolean => {
    if (isRunning(automationId)) return false
    launching.add(automationId)
    return true
  }
  const release = (automationId: string) => { launching.delete(automationId) }

  /**
   * The run of an event automation ended: read its probe again and keep what it sees as the baseline, without firing.
   * Whatever the run itself committed or wrote is thereby never news. Called while the run's row still says `running`,
   * so no pass can fire in between.
   */
  async function rebaseline(automationId: string): Promise<void> {
    const automation = database().select().from(automations).where(eq(automations.id, automationId)).get()
    if (!automation || !(EVENT_KINDS as readonly string[]).includes(automation.triggerKind)) return
    let state: string | null = null
    try {
      const trigger = parseTrigger(automation)
      const probe = deps.probes?.[trigger.kind as EventProbeKind]
      const previous = automation.triggerState ? JSON.parse(automation.triggerState) : null
      const seen = probe ? await probe(automation, trigger, previous) : null
      // Unreadable now: forget the state, so the next reading is a plain baseline.
      state = seen ? JSON.stringify(seen.state) : null
    } catch { state = null }
    database().update(automations).set({ triggerState: state }).where(eq(automations.id, automationId)).run()
    probedAt.set(automationId, now())
  }

  function finish(runRowId: string, outcome: RunOutcome): void {
    tracked.delete(runRowId)
    const at = new Date(now())
    const updated = database().update(automationRuns).set({ status: outcome.status, finishedAt: at, result: resultLine(outcome.result) })
      .where(and(eq(automationRuns.id, runRowId), eq(automationRuns.status, "running"))).returning().get()
    if (!updated) return
    const automation = database().update(automations).set({ lastStatus: outcome.status }).where(eq(automations.id, updated.automationId)).returning().get()
    deps.onChanged?.()
    if (automation) deps.onFinished?.({ automation, run: store.runView(updated) })
  }

  function track(runRowId: string, automationId: string, done: Promise<RunOutcome>): void {
    tracked.add(runRowId)
    const settle = async (outcome: RunOutcome) => {
      await rebaseline(automationId).catch(() => {})
      finish(runRowId, outcome)
    }
    void done.then(settle, (error) => settle({ status: "failed", result: error instanceof Error ? error.message : String(error) }))
  }

  /** Rows a restart left `running`: wait on the durable run again, or close them. Once per process. */
  function recover(): void {
    if (recovered) return
    recovered = true
    for (const run of running()) {
      if (tracked.has(run.id)) continue
      const done = deps.reattach?.(run) ?? null
      if (done) { track(run.id, run.automationId, done); continue }
      // Nobody knows what the lost run changed: an event trigger starts from a fresh baseline.
      database().update(automations).set({ triggerState: null })
        .where(and(eq(automations.id, run.automationId), inArray(automations.triggerKind, [...EVENT_KINDS]))).run()
      finish(run.id, { status: "failed", result: tm("automations.run.interrupted") })
    }
  }

  /** Why this automation may not start at all, or null. */
  function refusal(automation: Automation): string | null {
    if (automation.targetKind === "project") {
      if (!automation.projectId) return tm("automations.errors.project")
      // A protected project runs only what the owner created there on purpose.
      if (protectedProjectIds().has(automation.projectId) && !automation.protectedOk) return tm("automations.errors.protected")
    }
    return null
  }

  /** Scheduled and event runs of the automation in the last day (manual ones are the owner's own and do not count). */
  const recentRuns = (automationId: string): number => database().select({ id: automationRuns.id }).from(automationRuns)
    .where(and(eq(automationRuns.automationId, automationId), ne(automationRuns.reason, "manual"), gt(automationRuns.startedAt, new Date(now() - CAP_WINDOW_MS)))).all().length

  const exists = (automationId: string): boolean => Boolean(database().select({ id: automations.id }).from(automations).where(eq(automations.id, automationId)).get())

  /**
   * Start one run and record it. The caller holds the claim. A start that fails is recorded as a failed run (never
   * retried in a loop). "capped": the automation reached its daily cap and paused itself instead of starting.
   */
  async function launch(automation: Automation, reason: AutomationRunReason, context: string | null, occurrence: string): Promise<LaunchResult> {
    const startedAt = new Date(now())
    const record = (values: Partial<typeof automationRuns.$inferInsert>) => database().insert(automationRuns).values({
      automationId: automation.id, reason, startedAt, projectId: automation.projectId, notifyDesktop: automation.notifyDesktop, ...values,
    }).returning().get()
    const fail = (message: string): "failed" => {
      // Deleted meanwhile: there is nothing left to record against.
      if (!exists(automation.id)) return "failed"
      const row = record({ status: "failed", finishedAt: startedAt, result: resultLine(message) })
      const updated = database().update(automations).set({ lastRunAt: startedAt, lastStatus: "failed" }).where(eq(automations.id, automation.id)).returning().get()
      deps.onChanged?.()
      if (updated) deps.onFinished?.({ automation: updated, run: store.runView(row) })
      return "failed"
    }
    const refused = refusal(automation)
    if (refused) return fail(refused)
    // The safety cap: an automation that would start more often than the owner allowed stops itself and says why.
    if (reason !== "manual") {
      const count = recentRuns(automation.id)
      if (count >= automation.maxRunsPerDay) {
        database().update(automations).set({ status: "paused", nextRunAt: null, pausedReason: dailyCapReason(count), updatedAt: startedAt }).where(eq(automations.id, automation.id)).run()
        console.warn(`[automations] «${automation.id}» paused itself: ${count} runs in a day (cap ${automation.maxRunsPerDay})`)
        deps.onChanged?.()
        return "capped"
      }
    }
    const prompt = context ? `${automation.prompt}\n\n${context}` : automation.prompt
    let outcome: Awaited<ReturnType<StartRun>>
    try {
      outcome = await deps.start({ automation, reason, prompt, occurrence })
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error))
    }
    if (outcome.kind === "busy") return "busy"
    const { run } = outcome
    // The automation (or its project) was deleted while the turn was starting: a run nobody could see or stop is stopped now.
    const orphan = (): "failed" => {
      try { run.cancel?.() } catch { /* already over */ }
      void run.done.catch(() => {})
      console.warn(`[automations] «${automation.id}» was deleted while its run was starting; the run was cancelled`)
      return "failed"
    }
    if (!exists(automation.id)) return orphan()
    let row: AutomationRun
    try {
      row = record({ status: "running", chatId: run.chatId, subChatId: run.subChatId, projectId: run.projectId, runId: run.runId, provider: run.provider, model: run.model })
    } catch {
      return orphan()
    }
    database().update(automations).set({
      lastRunAt: startedAt, lastStatus: "running",
      // «Один чат»: the chat the first run made keeps the next ones.
      ...(automation.chatMode === "single" && automation.targetKind === "project" && automation.chatId !== run.chatId ? { chatId: run.chatId } : {}),
    }).where(eq(automations.id, automation.id)).run()
    track(row.id, automation.id, run.done)
    deps.onChanged?.()
    return "started"
  }

  /** `launch` under a claim the caller already took. */
  async function launchClaimed(automation: Automation, reason: AutomationRunReason, context: string | null, occurrence: string): Promise<LaunchResult> {
    try { return await launch(automation, reason, context, occurrence) } finally { release(automation.id) }
  }

  async function runSchedules(): Promise<number> {
    const at = now()
    const due = database().select().from(automations)
      .where(and(eq(automations.status, "active"), eq(automations.triggerKind, "schedule"), isNotNull(automations.nextRunAt), lte(automations.nextRunAt, new Date(at))))
      .orderBy(asc(automations.nextRunAt)).all()
    let started = 0
    for (const automation of due) {
      const trigger = parseTrigger(automation)
      if (trigger.kind !== "schedule") continue
      const dueAt = automation.nextRunAt!.getTime()
      // The first time after now: every time missed in between collapses into this one run.
      const next = nextRun(trigger.schedule, automation.timeZone, at)
      const advance = () => database().update(automations).set({ nextRunAt: next === null ? null : new Date(next) })
        .where(and(eq(automations.id, automation.id), eq(automations.nextRunAt, automation.nextRunAt!))).run()
      // Its previous run is still going: this time is skipped, not stacked behind it.
      if (isRunning(automation.id)) { advance(); continue }
      // No free slot: it stays due and runs (once) when one frees.
      if (load() >= cap) break
      if (!claim(automation.id)) continue
      const result = await launchClaimed(automation, at - dueAt > catchupMs ? "catchup" : "schedule", null, `${automation.id}:${dueAt}`)
      // Busy: it stays due. Capped: it paused itself, there is no next time.
      if (result === "busy" || result === "capped") continue
      advance()
      if (result === "started") started += 1
    }
    return started
  }

  async function runEvents(): Promise<number> {
    const at = now()
    const watching = database().select().from(automations)
      .where(and(eq(automations.status, "active"), inArray(automations.triggerKind, [...EVENT_KINDS]))).all()
    let started = 0
    for (const automation of watching) {
      if (at - (probedAt.get(automation.id) ?? -Infinity) < probeInterval) continue
      // Its run is going (its end takes the new baseline) or starting: nothing is read meanwhile.
      if (isRunning(automation.id)) continue
      probedAt.set(automation.id, at)
      const trigger = parseTrigger(automation)
      const probe = deps.probes?.[trigger.kind as EventProbeKind]
      if (!probe) continue
      let previous: unknown = null
      try { previous = automation.triggerState ? JSON.parse(automation.triggerState) : null } catch { previous = null }
      let seen: ProbeResult | null
      try { seen = await probe(automation, trigger, previous) } catch { seen = null }
      if (!seen) continue
      const remember = () => {
        const state = JSON.stringify(seen!.state)
        if (state !== automation.triggerState) database().update(automations).set({ triggerState: state }).where(eq(automations.id, automation.id)).run()
      }
      if (!seen.fire) { remember(); continue }
      // No free slot, or a start began while the probe was read: the state is not advanced, so a later pass sees the same news plus anything newer.
      if (load() >= cap || !claim(automation.id)) continue
      const result = await launchClaimed(automation, "event", seen.context ?? null, `${automation.id}:${at}`)
      if (result === "busy" || result === "capped") continue
      remember()
      if (result === "started") started += 1
    }
    return started
  }

  return {
    store,

    /** One pass: recover after a restart, start what is due, read the event probes. Returns how many runs started. */
    async tick(): Promise<number> {
      recover()
      return (await runSchedules()) + (await runEvents())
    },

    /** «Запустить сейчас»: one run now, whatever the schedule and the pause; never a second one beside a run in progress. */
    async runNow(id: string): Promise<FireResult> {
      recover()
      const automation = store.row(id)
      if (!claim(id)) throw new AutomationError("CONFLICT", tm("automations.errors.alreadyRunning"), "running")
      const result = await launchClaimed(automation, "manual", null, `${id}:manual:${now()}`)
      return result === "capped" ? "failed" : result
    },

    /** A webhook arrived for this automation. */
    async fire(id: string, context: string | null): Promise<FireResult> {
      recover()
      const automation = store.row(id)
      if (automation.status !== "active") return "paused"
      const at = now()
      if (at - (hookedAt.get(id) ?? -Infinity) < webhookInterval || load() >= cap || !claim(id)) return "busy"
      hookedAt.set(id, at)
      const result = await launchClaimed(automation, "event", context, `${id}:${at}`)
      return result === "capped" ? "paused" : result
    },

    /** Runs in progress this process waits on (tests). */
    trackedCount: () => tracked.size,
  }
}

export type AutomationRunner = ReturnType<typeof createAutomationRunner>
