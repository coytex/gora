import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { eq } from "drizzle-orm"
import { describe, expect, it } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import * as schema from "../../db/schema"
import { PROTECTED_AUTOMATION_PROJECTS } from "../../../../shared/automations/types"
import { createAutomationRunner, type AutomationRunnerDeps, type FinishedNotice, type Probe, type RunOutcome, type StartRequest } from "../runner"
import { AutomationError, type AutomationInput } from "../store"

const at = (iso: string) => Date.parse(iso)
const MSK = "Europe/Moscow"
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A runner over an in-memory profile with a fake clock and a fake «start a turn». */
function setup(options: Partial<AutomationRunnerDeps> = {}) {
  const db = drizzle(new Database(":memory:"), { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
  db.insert(schema.projects).values({ id: "p1", name: "Shop", path: "/srv/p1" }).run()
  const state = { clock: at("2026-11-26T10:00:00Z"), busy: false, fail: null as string | null, during: null as null | (() => void | Promise<void>), cancelled: 0 }
  const starts: StartRequest[] = []
  const pending: Array<(outcome: RunOutcome) => void> = []
  const finished: FinishedNotice[] = []
  const runner = createAutomationRunner({
    database: () => db as never,
    now: () => state.clock,
    start: async (request) => {
      if (state.fail) throw new Error(state.fail)
      if (state.busy) return { kind: "busy" }
      starts.push(request)
      const n = starts.length
      const done = new Promise<RunOutcome>((resolve) => pending.push(resolve))
      // A start takes a moment (it makes a chat): whatever `during` does happens inside that moment.
      await state.during?.()
      return { kind: "started", run: { chatId: `chat${n}`, subChatId: `sub${n}`, projectId: request.automation.projectId, runId: `run${n}`, provider: "claude-code", model: null, done, cancel: () => { state.cancelled += 1 } } }
    },
    onFinished: (notice) => finished.push(notice),
    ...options,
  })
  /** Finish the oldest run in progress. */
  const settle = async (outcome: RunOutcome = { status: "done", result: "Готово: всё в порядке." }) => { pending.shift()!(outcome); await flush() }
  const daily = (extra: Partial<AutomationInput> = {}): AutomationInput => ({
    name: "Утренняя сводка", prompt: "Собери сводку", target: { kind: "hub" }, timeZone: MSK,
    trigger: { kind: "schedule", schedule: { kind: "daily", time: "18:30" } }, ...extra,
  })
  return { db, state, starts, finished, runner, store: runner.store, settle, daily, pendingCount: () => pending.length }
}

describe("automation schedules", () => {
  it("schedules the next run on create, starts it once when due and moves on", async () => {
    const { state, starts, runner, store, settle, daily } = setup()
    const a = store.create(daily())
    // 18:30 Moscow today.
    expect(a.nextRunAt).toBe(at("2026-11-26T15:30:00Z"))
    expect(await runner.tick()).toBe(0)

    state.clock = at("2026-11-26T15:30:20Z")
    expect(await runner.tick()).toBe(1)
    expect(starts).toHaveLength(1)
    expect(starts[0]).toMatchObject({ reason: "schedule", prompt: "Собери сводку", occurrence: `${a.id}:${at("2026-11-26T15:30:00Z")}` })
    expect(store.get(a.id)).toMatchObject({ nextRunAt: at("2026-11-27T15:30:00Z"), lastRunAt: state.clock, lastStatus: "running", running: true })
    // The same tick again starts nothing.
    expect(await runner.tick()).toBe(0)

    await settle()
    expect(store.get(a.id)).toMatchObject({ lastStatus: "done", running: false })
    const [run] = store.runs(a.id)
    expect(run).toMatchObject({ reason: "schedule", status: "done", chatId: "chat1", subChatId: "sub1", provider: "claude-code", result: "Готово: всё в порядке.", durationMs: 0 })
  })

  it("runs once after a long stop, never once per missed time", async () => {
    const { state, starts, runner, store, daily } = setup()
    const a = store.create(daily())
    // The server was down for five days.
    state.clock = at("2026-12-01T09:00:00Z")
    expect(await runner.tick()).toBe(1)
    expect(starts).toHaveLength(1)
    expect(starts[0]!.reason).toBe("catchup")
    // The next time is the first one after now, not one of the missed ones.
    expect(store.get(a.id).nextRunAt).toBe(at("2026-12-01T15:30:00Z"))
    expect(await runner.tick()).toBe(0)
    expect(store.runs(a.id)).toHaveLength(1)
  })

  it("survives a restart: the due time and the run in progress are rows, not memory", async () => {
    const first = setup()
    const a = first.store.create(first.daily())
    first.state.clock = at("2026-11-26T15:31:00Z")
    await first.runner.tick()
    expect(first.store.runs(a.id)[0]!.status).toBe("running")

    // A new process over the same database: the durable run is still known, so it is waited on again.
    let resolveRun: (outcome: RunOutcome) => void = () => {}
    const second = createAutomationRunner({
      database: () => first.db as never, now: () => first.state.clock,
      start: async () => { throw new Error("must not start again") },
      reattach: (run) => (run.runId === "run1" ? new Promise<RunOutcome>((resolve) => { resolveRun = resolve }) : null),
    })
    expect(await second.tick()).toBe(0)
    expect(second.trackedCount()).toBe(1)
    resolveRun({ status: "done", result: "после перезапуска" })
    await flush()
    expect(second.store.runs(a.id)[0]).toMatchObject({ status: "done", result: "после перезапуска" })

    // A run whose durable run is gone is closed as interrupted, and the schedule goes on.
    first.state.clock = at("2026-11-27T15:31:00Z")
    await first.runner.tick()
    const third = createAutomationRunner({ database: () => first.db as never, now: () => first.state.clock, start: async () => ({ kind: "busy" }), reattach: () => null })
    await third.tick()
    expect(third.store.runs(a.id)[0]).toMatchObject({ status: "failed", result: "Запуск прервался из-за перезапуска сервера." })
    expect(third.store.get(a.id).nextRunAt).toBe(at("2026-11-28T15:30:00Z"))
  })

  it("respects the concurrency cap: the rest stay due and start when a slot frees", async () => {
    const { state, starts, runner, store, settle, daily } = setup({ concurrency: 2 })
    const ids = ["A", "B", "C"].map((name) => store.create(daily({ name })).id)
    state.clock = at("2026-11-26T15:30:30Z")
    expect(await runner.tick()).toBe(2)
    expect(await runner.tick()).toBe(0)
    expect(store.get(ids[2]!)).toMatchObject({ running: false, nextRunAt: at("2026-11-26T15:30:00Z") })
    await settle()
    expect(await runner.tick()).toBe(1)
    expect(starts.map((s) => s.automation.name)).toEqual(["A", "B", "C"])
    expect(store.get(ids[2]!).nextRunAt).toBe(at("2026-11-27T15:30:00Z"))
  })

  it("skips a time whose previous run is still going instead of stacking it", async () => {
    const { state, starts, runner, store, daily } = setup()
    const a = store.create(daily({ trigger: { kind: "schedule", schedule: { kind: "hours", every: 1, time: "00:00" } } }))
    state.clock = at("2026-11-26T11:00:10Z")
    await runner.tick()
    state.clock = at("2026-11-26T12:00:10Z")
    expect(await runner.tick()).toBe(0)
    expect(starts).toHaveLength(1)
    expect(store.get(a.id).nextRunAt).toBe(at("2026-11-26T13:00:00Z"))
  })

  it("waits for a busy chat without losing or repeating the run", async () => {
    const { state, starts, runner, store, daily } = setup()
    const a = store.create(daily())
    state.clock = at("2026-11-26T15:31:00Z")
    state.busy = true
    expect(await runner.tick()).toBe(0)
    expect(store.runs(a.id)).toHaveLength(0)
    state.busy = false
    state.clock = at("2026-11-26T15:33:00Z")
    expect(await runner.tick()).toBe(1)
    expect(starts).toHaveLength(1)
  })

  it("records a start that fails as a failed run and does not retry it in a loop", async () => {
    const { state, finished, runner, store, daily } = setup()
    const a = store.create(daily())
    state.clock = at("2026-11-26T15:31:00Z")
    state.fail = "Claude Code (claude-code) is limited until 20:00. No other provider is usable now."
    expect(await runner.tick()).toBe(0)
    expect(store.runs(a.id)[0]).toMatchObject({ status: "failed", result: state.fail })
    expect(store.get(a.id)).toMatchObject({ lastStatus: "failed", nextRunAt: at("2026-11-27T15:30:00Z") })
    expect(finished).toHaveLength(1)
    expect(await runner.tick()).toBe(0)
    expect(store.runs(a.id)).toHaveLength(1)
  })

  it("does not run while paused and does not catch up the paused stretch", async () => {
    const { state, starts, runner, store, daily } = setup()
    const a = store.create(daily())
    expect(store.setStatus(a.id, "paused")).toMatchObject({ status: "paused", nextRunAt: null })
    state.clock = at("2026-11-29T16:00:00Z")
    expect(await runner.tick()).toBe(0)
    expect(store.setStatus(a.id, "active").nextRunAt).toBe(at("2026-11-30T15:30:00Z"))
    expect(await runner.tick()).toBe(0)
    expect(starts).toHaveLength(0)
  })

  it("«Запустить сейчас» starts one run, also when paused, and never beside a run in progress", async () => {
    const { starts, finished, runner, store, settle, daily } = setup()
    const a = store.create(daily({ status: "paused" }))
    expect(await runner.runNow(a.id)).toBe("started")
    expect(starts[0]!.reason).toBe("manual")
    await expect(runner.runNow(a.id)).rejects.toBeInstanceOf(AutomationError)
    await settle({ status: "failed", result: "Engine error" })
    expect(store.runs(a.id)[0]).toMatchObject({ reason: "manual", status: "failed", result: "Engine error" })
    // The owner is told about the end of the run.
    expect(finished).toHaveLength(1)
    expect(finished[0]).toMatchObject({ automation: { id: a.id, notifyMobile: true }, run: { status: "failed" } })
    // The schedule of a paused automation stays off.
    expect(store.get(a.id).nextRunAt).toBeNull()
  })

  it("keeps the chat of «один чат» for the next runs", async () => {
    const { state, runner, store, settle, daily, db } = setup()
    const a = store.create(daily({ target: { kind: "project", projectId: "p1", chat: "single" } }))
    state.clock = at("2026-11-26T15:31:00Z")
    await runner.tick()
    await settle()
    expect(db.select().from(schema.automations).where(eq(schema.automations.id, a.id)).get()!.chatId).toBe("chat1")
    expect(store.get(a.id)).toMatchObject({ target: { kind: "project", projectId: "p1", chat: "single" }, projectName: "Shop" })
  })
})

describe("event triggers", () => {
  const commitProbe = (head: { sha: string }): Probe => async (_automation, _trigger, previous) => {
    const before = (previous as { sha?: string } | null)?.sha
    return { state: { sha: head.sha }, fire: Boolean(before) && before !== head.sha, context: `commits ${before}..${head.sha}` }
  }

  it("takes a baseline first, fires once per change and passes what happened to the agent", async () => {
    const head = { sha: "aaa" }
    const { state, starts, runner, store, settle } = setup({ probes: { commit: commitProbe(head) } })
    const a = store.create({ name: "Заметки о выпуске", prompt: "Подготовь заметки", target: { kind: "project", projectId: "p1", chat: "new" }, trigger: { kind: "commit" }, timeZone: MSK })
    expect(a.nextRunAt).toBeNull()
    // The first reading is the baseline: nothing fires for what was already there.
    expect(await runner.tick()).toBe(0)
    state.clock += 61_000
    expect(await runner.tick()).toBe(0)

    head.sha = "bbb"
    // Probes are read at most once a minute.
    state.clock += 10_000
    expect(await runner.tick()).toBe(0)
    state.clock += 61_000
    expect(await runner.tick()).toBe(1)
    expect(starts[0]).toMatchObject({ reason: "event", prompt: "Подготовь заметки\n\ncommits aaa..bbb" })

    await settle()
    // A commit after the run ended is news again.
    head.sha = "ccc"
    state.clock += 61_000
    expect(await runner.tick()).toBe(1)
    expect(starts[1]!.prompt).toContain("commits bbb..ccc")
    await settle()
    state.clock += 61_000
    expect(await runner.tick()).toBe(0)
    expect(store.runs(a.id)).toHaveLength(2)
  })

  it("never fires on its own output: what the run committed or wrote is the new baseline, not news", async () => {
    const head = { sha: "aaa" }
    const { state, starts, runner, store, settle } = setup({ probes: { commit: commitProbe(head) } })
    const a = store.create({ name: "Журнал изменений", prompt: "Обнови журнал и закоммить", target: { kind: "project", projectId: "p1", chat: "new" }, trigger: { kind: "commit" }, timeZone: MSK })
    await runner.tick()
    head.sha = "owner-1"
    state.clock += 61_000
    expect(await runner.tick()).toBe(1)

    // The agent works in the project's own folder and commits there while it runs.
    head.sha = "agent-1"
    state.clock += 61_000
    expect(await runner.tick()).toBe(0)
    head.sha = "agent-2"
    await settle()
    // Pass after pass: its own commits never start it again.
    for (let i = 0; i < 5; i++) {
      state.clock += 61_000
      expect(await runner.tick()).toBe(0)
    }
    expect(starts).toHaveLength(1)
    expect(store.runs(a.id)).toHaveLength(1)

    // The same after «Запустить сейчас»: a manual run's commit is not an event either.
    await runner.runNow(a.id)
    head.sha = "agent-3"
    await settle()
    state.clock += 61_000
    expect(await runner.tick()).toBe(0)
    // The owner's next commit still fires, once.
    head.sha = "owner-2"
    state.clock += 61_000
    expect(await runner.tick()).toBe(1)
    expect(starts.at(-1)!.prompt).toContain("commits agent-3..owner-2")
  })

  it("pauses itself with the reason when it starts more often than the daily cap allows", async () => {
    // A trigger that sees news on every reading: what a self-feeding automation would look like if the baseline failed.
    let n = 0
    const always: Probe = async (_a, _t, previous) => ({ state: { n: ++n }, fire: previous !== null, context: "news" })
    const { state, starts, finished, runner, store, settle } = setup({ probes: { file: always }, probeIntervalMs: 0 })
    const a = store.create({ name: "Файлы", prompt: "Разбери", target: { kind: "project", projectId: "p1", chat: "new" }, trigger: { kind: "file", folder: "inbox" }, maxRunsPerDay: 3 })
    expect(a.maxRunsPerDay).toBe(3)
    await runner.tick()
    for (let i = 0; i < 10; i++) {
      state.clock += 5 * 60_000
      if (await runner.tick()) await settle()
    }
    // Three runs, then it stopped itself and says why.
    expect(starts).toHaveLength(3)
    expect(store.get(a.id)).toMatchObject({ status: "paused", pausedReason: { kind: "daily-cap", count: 3 }, nextRunAt: null })
    expect(finished).toHaveLength(3)
    // The owner can still run it by hand, and turning it on again clears the reason.
    expect(await runner.runNow(a.id)).toBe("started")
    await settle()
    expect(store.setStatus(a.id, "active")).toMatchObject({ status: "active", pausedReason: null })
    // A day later the count is fresh.
    state.clock += 24 * 3_600_000
    await runner.tick()
    state.clock += 60_000
    expect(await runner.tick()).toBe(1)
  })

  it("the daily cap holds for schedules and webhooks too, defaults to 24 and refuses a schedule that cannot fit it", async () => {
    const { state, starts, runner, store, settle, daily } = setup()
    expect(store.create(daily()).maxRunsPerDay).toBe(24)
    // Every 15 minutes is 96 runs a day: it needs a higher cap, said when saving.
    const quarter = { kind: "schedule", schedule: { kind: "cron", cron: "*/15 * * * *" } } as const
    expect(() => store.create(daily({ name: "Часто", trigger: quarter }))).toThrowError(/24/)
    const often = store.create(daily({ name: "Часто", trigger: quarter, maxRunsPerDay: 96 }))
    expect(often.maxRunsPerDay).toBe(96)
    store.delete(often.id)
    expect(() => store.create(daily({ maxRunsPerDay: 0 }))).toThrowError(AutomationError)
    // An hourly schedule fits the default exactly and never trips it.
    const hourly = store.create(daily({ name: "Каждый час", trigger: { kind: "schedule", schedule: { kind: "hours", every: 1, time: "00:00" } } }))
    for (let i = 0; i < 30; i++) {
      state.clock += 3_600_000
      await runner.tick()
      while (true) { try { await settle() } catch { break } }
    }
    expect(store.get(hourly.id)).toMatchObject({ status: "active", pausedReason: null })
    expect(starts.filter((s) => s.automation.id === hourly.id).length).toBeGreaterThanOrEqual(29)

    const hook = store.create({ name: "Запрос", prompt: "Обработай", target: { kind: "hub" }, trigger: { kind: "webhook" }, maxRunsPerDay: 2 })
    for (let i = 0; i < 2; i++) {
      state.clock += 31_000
      expect(await runner.fire(hook.id, null)).toBe("started")
      await settle()
    }
    state.clock += 31_000
    expect(await runner.fire(hook.id, null)).toBe("paused")
    expect(store.get(hook.id).pausedReason).toEqual({ kind: "daily-cap", count: 2 })
  })

  it("ignores a probe that cannot read now, and a paused automation", async () => {
    let readable = false
    const probe: Probe = async (_a, _t, previous) => (readable ? { state: { n: 1 }, fire: previous !== null } : null)
    const { state, starts, runner, store } = setup({ probes: { file: probe } })
    const a = store.create({ name: "Файлы", prompt: "Разбери", target: { kind: "project", projectId: "p1", chat: "new" }, trigger: { kind: "file", folder: "inbox" } })
    expect(await runner.tick()).toBe(0)
    store.setStatus(a.id, "paused")
    readable = true
    state.clock += 61_000
    expect(await runner.tick()).toBe(0)
    expect(starts).toHaveLength(0)
  })

  it("a webhook fires at once, spaced out, and not while paused", async () => {
    const { state, starts, runner, store, settle } = setup()
    const a = store.create({ name: "Запрос", prompt: "Обработай", target: { kind: "hub" }, trigger: { kind: "webhook" } })
    expect(await runner.fire(a.id, "payload")).toBe("started")
    expect(starts[0]).toMatchObject({ reason: "event", prompt: "Обработай\n\npayload" })
    // Still running, then too soon after the last start.
    expect(await runner.fire(a.id, "again")).toBe("busy")
    await settle()
    expect(await runner.fire(a.id, "again")).toBe("busy")
    state.clock += 31_000
    expect(await runner.fire(a.id, "again")).toBe("started")
    await settle()
    store.setStatus(a.id, "paused")
    state.clock += 31_000
    expect(await runner.fire(a.id, "x")).toBe("paused")
    expect(starts).toHaveLength(2)
  })
})

describe("overlapping starts", () => {
  it("a double «Запустить сейчас», a tick and a webhook that overlap start one run", async () => {
    const { state, starts, runner, store, settle, daily, db } = setup()
    const a = store.create(daily())
    // Two clicks in the same instant: the second is refused before anything is awaited.
    const first = runner.runNow(a.id)
    await expect(runner.runNow(a.id)).rejects.toMatchObject({ reason: "running" })
    expect(await first).toBe("started")
    expect(starts).toHaveLength(1)
    await settle()

    // While a manual start is in flight, the due schedule tick and a webhook stay out.
    const hook = store.create({ name: "Запрос", prompt: "Обработай", target: { kind: "hub" }, trigger: { kind: "webhook" } })
    state.clock = at("2026-11-26T15:31:00Z")
    let overlapped: Array<number | string> = []
    state.during = async () => {
      state.during = null
      overlapped = [await runner.tick(), await runner.fire(hook.id, null).catch(() => "threw")]
    }
    // Cap 2: the claim of the start in flight counts, so the tick and the webhook cannot both get in.
    const slow = runner.runNow(hook.id)
    expect(await slow).toBe("started")
    expect(overlapped[1]).toBe("busy")
    expect(starts.filter((s) => s.automation.id === hook.id)).toHaveLength(1)
    expect(db.select().from(schema.automationRuns).all().filter((run) => run.status === "running").length).toBeLessThanOrEqual(2)
  })

  it("claims count toward the concurrency cap", async () => {
    const { state, starts, runner, store, daily } = setup({ concurrency: 1 })
    const one = store.create(daily({ name: "A" }))
    const two = store.create(daily({ name: "B" }))
    let inside: unknown = null
    state.during = async () => { state.during = null; inside = await runner.fire(two.id, null).catch(() => "threw") }
    expect(await runner.runNow(one.id)).toBe("started")
    // The start in flight already fills the only slot.
    expect(inside).toBe("busy")
    const hook = store.create({ name: "Запрос", prompt: "x", target: { kind: "hub" }, trigger: { kind: "webhook" } })
    expect(await runner.fire(hook.id, null)).toBe("busy")
    expect(starts).toHaveLength(1)
  })

  it("an automation deleted while its run was starting: the run is cancelled, nothing is left untracked and nothing throws", async () => {
    const { state, starts, finished, runner, store, daily, db } = setup()
    const a = store.create(daily())
    state.during = () => { store.delete(a.id) }
    await expect(runner.runNow(a.id)).resolves.toBe("failed")
    expect(starts).toHaveLength(1)
    expect(state.cancelled).toBe(1)
    expect(runner.trackedCount()).toBe(0)
    expect(db.select().from(schema.automationRuns).all()).toEqual([])
    expect(finished).toEqual([])

    // The same from a tick, and when the start itself fails after the delete.
    const b = store.create(daily({ name: "B" }))
    state.clock = at("2026-11-26T15:31:00Z")
    state.during = () => { store.delete(b.id); throw new Error("provider unavailable") }
    await expect(runner.tick()).resolves.toBe(0)
    expect(state.cancelled).toBe(1)
    expect(db.select().from(schema.automationRuns).all()).toEqual([])
    // Its project deleted mid-start takes the automation with it.
    const c = store.create(daily({ name: "C", target: { kind: "project", projectId: "p1", chat: "new" } }))
    state.during = () => { db.delete(schema.projects).where(eq(schema.projects.id, "p1")).run() }
    await expect(runner.runNow(c.id)).resolves.toBe("failed")
    expect(state.cancelled).toBe(2)
  })
})

describe("safety of what may run where", () => {
  it("validates what the owner saves", () => {
    const { store, daily } = setup()
    const code = (input: AutomationInput) => { try { store.create(input); return null } catch (error) { return (error as AutomationError).reason } }
    expect(code(daily({ name: "  " }))).toBe("name")
    expect(code(daily({ prompt: "" }))).toBe("prompt")
    expect(code(daily({ target: { kind: "project", projectId: "nope", chat: "new" } }))).toBe("project")
    expect(code(daily({ trigger: { kind: "schedule", schedule: { kind: "weekly", time: "09:00", days: [] } } }))).toBe("schedule-days")
    expect(code(daily({ timeZone: "Mars/Olympus" }))).toBe("time-zone")
    // A commit or a preview error belongs to a project.
    expect(code(daily({ trigger: { kind: "commit" } }))).toBe("needs-project")
    // A folder inside the project is relative and cannot climb out; for the Hub it is absolute.
    const inProject = { kind: "project", projectId: "p1", chat: "new" } as const
    expect(code(daily({ target: inProject, trigger: { kind: "file", folder: "../other" } }))).toBe("folder")
    expect(code(daily({ target: inProject, trigger: { kind: "file", folder: "/etc" } }))).toBe("folder")
    expect(code(daily({ trigger: { kind: "file", folder: "inbox" } }))).toBe("folder")
    expect(code(daily({ target: inProject, trigger: { kind: "file", folder: "inbox/" } }))).toBeNull()
  })

  it("a protected project takes an automation only with the owner's confirmation, and runs nothing without it", async () => {
    const { db, state, starts, runner, store, daily } = setup()
    const rt = PROTECTED_AUTOMATION_PROJECTS[0]!
    db.insert(schema.projects).values({ id: rt, name: "orders", path: "/srv/orders" }).run()
    const target = { kind: "project", projectId: rt, chat: "new" } as const
    expect(() => store.create(daily({ target }))).toThrowError(AutomationError)
    // Moving an existing automation there needs the confirmation too.
    const other = store.create(daily({ name: "Другая" }))
    expect(() => store.update(other.id, daily({ name: "Другая", target }))).toThrowError(AutomationError)

    const confirmed = store.create(daily({ target, confirmProtected: true }))
    // An edit of other fields keeps the confirmation.
    expect(store.update(confirmed.id, daily({ name: "Сводка orders", target })).name).toBe("Сводка orders")

    // A row that reached the project without the confirmation (written around the store) never starts.
    db.update(schema.automations).set({ protectedOk: false }).where(eq(schema.automations.id, confirmed.id)).run()
    store.delete(other.id)
    state.clock = at("2026-11-26T15:31:00Z")
    expect(await runner.tick()).toBe(0)
    expect(starts).toHaveLength(0)
    expect(store.runs(confirmed.id)[0]).toMatchObject({ status: "failed" })
    await expect(runner.runNow(confirmed.id)).resolves.toBe("failed")
    expect(starts).toHaveLength(0)
  })

  it("creates nothing by itself: a fresh profile has no automations", () => {
    const { store } = setup()
    expect(store.list()).toEqual([])
  })

  it("deleting a project deletes its automations and their history", async () => {
    const { db, runner, store, settle, daily } = setup()
    const a = store.create(daily({ target: { kind: "project", projectId: "p1", chat: "new" } }))
    await runner.runNow(a.id)
    await settle()
    db.delete(schema.projects).where(eq(schema.projects.id, "p1")).run()
    expect(store.list()).toEqual([])
    expect(db.select().from(schema.automationRuns).all()).toEqual([])
  })

  it("lists the finished runs the owner wants a desktop notification for", async () => {
    const { state, runner, store, settle, daily } = setup()
    const loud = store.create(daily({ name: "Громкая" }))
    const quiet = store.create(daily({ name: "Тихая", delivery: { desktop: false, mobile: false } }))
    await runner.runNow(loud.id)
    await runner.runNow(quiet.id)
    const since = state.clock
    state.clock += 90_000
    await settle()
    await settle()
    expect(store.finishedSince(since)).toMatchObject([{ automationId: loud.id, name: "Громкая", status: "done", finishedAt: state.clock }])
    expect(store.finishedSince(state.clock)).toEqual([])
    expect(store.runs(loud.id)[0]!.durationMs).toBe(90_000)
  })
})
