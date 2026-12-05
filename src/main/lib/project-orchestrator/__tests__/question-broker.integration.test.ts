/**
 * The coordinator core against a real SQLite database (all migrations) with a fake engine: question routing and the
 * broker's states, the durable orchestrator inbox and its replay, queued messages, reassign and the supervisor tick.
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs run <this file>
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ dir: "" }))

vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [], fromId: () => null },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" },
}))

vi.mock("../../db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../db")>()
  const Database = (await import("better-sqlite3")).default
  const { drizzle } = await import("drizzle-orm/better-sqlite3")
  const { migrateDatabase, REPO_MIGRATIONS_DIR } = await import("../../db/migrate")
  const { registerSqliteFunctions } = await import("../../db/sqlite")
  const schema = await import("../../db/schema")
  let sqlite: InstanceType<typeof Database> | null = null
  let db: ReturnType<typeof drizzle<typeof schema>> | null = null
  const open = () => {
    if (db) return db
    sqlite = new Database(join(state.dir, "agents.db"))
    sqlite.pragma("foreign_keys = ON")
    registerSqliteFunctions(sqlite)
    db = drizzle(sqlite, { schema })
    migrateDatabase(db, REPO_MIGRATIONS_DIR)
    return db
  }
  return { ...actual, getDatabase: () => open(), getSqlite: () => { open(); return sqlite! }, isDatabaseOpen: () => Boolean(sqlite?.open) }
})

import { eq } from "drizzle-orm"
import { chats, getDatabase, projects, subChats } from "../../db"
import { createProjectTask, ensureProjectChat, getTask, updateTask } from "../repository"
import { ProjectTaskRunner, type EngineTurnHandle, type EngineTurnInput } from "../runner"
import { QuestionBroker, installQuestionHooks, matchOption, type BrokerHost } from "../question-broker"
import {
  addPendingMessage, enqueueInbox, getQuestion, listPendingMessages, listQuestions, listUndeliveredInbox, markInboxDelivered,
} from "../question-store"
import { runAnswerAction, runAskOwnerAction, runMonitorAction, runQuestionsAction, readTaskTail } from "../task-control"
import { getTaskExecutionView } from "../execution-view"
import { askOwnerQuestion, respondToolApproval, setQuestionHooks } from "../../engines/claude/approvals"
import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"

let projectId = ""
let orchestratorChatId = ""
let seq = 0

async function fakeCreateWorkspace(input: any, context: any) {
  const db = getDatabase()
  const existing = db.select().from(chats).where(eq(chats.id, context.workspaceId)).get()
  if (existing) return { ...existing, subChats: db.select().from(subChats).where(eq(subChats.chatId, existing.id)).all() }
  const chat = db.insert(chats).values({ id: context.workspaceId, name: input.name, projectId: input.projectId, kind: "workspace", worktreePath: state.dir }).returning().get()
  const sub = db.insert(subChats).values({
    chatId: chat.id, mode: input.mode,
    messages: JSON.stringify([{ id: "m1", role: "user", parts: [{ type: "text", text: input.initialMessage }] }]),
  }).returning().get()
  return { ...chat, subChats: [sub] } as any
}

async function makeTask(title: string, extra: Record<string, unknown> = {}) {
  seq += 1
  const { task } = await createProjectTask({
    orchestratorChatId, title, brief: { objective: title, inputFiles: [], constraints: [], successCriteria: [] },
    provider: "claude-code", idempotencyKey: `qb-${seq}-${title}`, ...extra,
  } as any, { createWorkspace: fakeCreateWorkspace as any })
  return task
}

const q = (question: string, options: string[] = []) => [{ question, header: "Question", options: options.map((label) => ({ label, description: "" })) }]

function fakeHost() {
  const calls = { main: [] as any[], sent: [] as any[], status: [] as string[], changed: [] as string[] }
  const host: BrokerHost & { failSend?: boolean } = {
    enqueueForMain: (chatId, row) => { calls.main.push({ chatId, ...row }) },
    sendToTask: async (taskId, text, origin) => {
      if (host.failSend) throw new Error("task is gone")
      calls.sent.push({ taskId, text, origin })
    },
    taskChanged: (taskId) => { calls.changed.push(taskId) },
    postStatus: (_chatId, text) => { calls.status.push(text) },
  }
  return { host, calls }
}

type Behavior = (input: EngineTurnInput, signal: AbortSignal) => Promise<{ failed: boolean; errorText: string | null; cancelled?: boolean }>
function fakeEngine(behaviors: { task?: Behavior; orchestrator?: Behavior } = {}) {
  const orchestratorPrompts: string[] = []
  const taskInputs: EngineTurnInput[] = []
  const startTurn = async (input: EngineTurnInput): Promise<EngineTurnHandle> => {
    const controller = new AbortController()
    const isOrchestrator = input.chatId === orchestratorChatId
    if (isOrchestrator) orchestratorPrompts.push(input.prompt)
    else taskInputs.push(input)
    const behavior = (isOrchestrator ? behaviors.orchestrator : behaviors.task) ?? (async () => ({ failed: false, errorText: null }))
    return { done: behavior(input, controller.signal), cancel: () => controller.abort() }
  }
  return { startTurn, orchestratorPrompts, taskInputs }
}
const hangUntilAbort: Behavior = (_input, signal) => new Promise((resolve) => signal.addEventListener("abort", () => resolve({ failed: true, errorText: "Cancelled" })))

async function waitFor<T>(read: () => T, ok: (v: T) => boolean, timeoutMs = 5_000): Promise<T> {
  const start = Date.now()
  for (;;) {
    const value = read()
    if (ok(value)) return value
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out; last value: ${JSON.stringify(value)}`)
    await new Promise((r) => setTimeout(r, 15))
  }
}

beforeAll(() => {
  if (!process.versions.electron) return
  state.dir = mkdtempSync(join(tmpdir(), "gora-qb-"))
  installRuntime(createTestRuntime({ profileRoot: state.dir }))
  projectId = getDatabase().insert(projects).values({ name: "QB", path: state.dir }).returning().get().id
  orchestratorChatId = ensureProjectChat(projectId, { provider: "codex", model: "gpt-5.3-codex/high" }).chat.id
})
afterAll(() => {
  setQuestionHooks(null)
  if (state.dir) rmSync(state.dir, { recursive: true, force: true })
})

describe.skipIf(!process.versions.electron)("question broker", () => {
  const open = (broker: QuestionBroker, taskId: string, question: string, extra: Record<string, unknown> = {}) =>
    broker.open({ taskId, source: "ask_user", toolUseId: `tu-${++seq}`, questions: q(question), ...extra } as any)!

  it("stores a technical question first and sends it to the main agent with its full text and a deadline", async () => {
    const task = await makeTask("Routing a")
    const { host, calls } = fakeHost()
    const broker = new QuestionBroker({ now: () => 1_000_000, mainDeadlineMs: () => 600_000 })
    broker.bind(host)
    const question = open(broker, task.id, "Which test runner: vitest or jest?")
    expect(getQuestion(question.id)).toMatchObject({ state: "open", routedTo: "main", risk: "normal", mainDeadlineAt: 1_600_000, taskId: task.id, orchestratorChatId })
    expect(calls.main).toHaveLength(1)
    expect(calls.main[0]).toMatchObject({ kind: "question", decision: true, taskId: task.id, questionId: question.id })
    expect(calls.main[0].text).toContain("Which test runner: vitest or jest?")
    expect(calls.main[0].text).toContain(`action=answer {questionId: "${question.id}"`)
    expect(calls.status).toEqual([])
  })

  it("sends a question about money straight to the owner and only informs the main agent", async () => {
    const task = await makeTask("Routing b")
    const { host, calls } = fakeHost()
    const broker = new QuestionBroker()
    broker.bind(host)
    const question = open(broker, task.id, "Should I buy the paid plan?")
    expect(getQuestion(question.id)).toMatchObject({ state: "escalated", routedTo: "owner", risk: "high", riskReasons: ["money"] })
    expect(calls.main[0]).toMatchObject({ decision: false })
    expect(calls.main[0].text).toContain("Do not answer it")
    expect(calls.status).toHaveLength(1)
  })

  it("the owner's «always ask me» policy sends every question to the owner", async () => {
    const task = await makeTask("Routing c")
    const { host } = fakeHost()
    const broker = new QuestionBroker({ routing: () => "always-owner" })
    broker.bind(host)
    expect(open(broker, task.id, "Tabs or spaces?").routedTo).toBe("owner")
  })

  it("the main agent cannot decide what the hard rules gave to the owner, until it has put the question to them", async () => {
    const task = await makeTask("Rule enforced")
    const { host } = fakeHost()
    const broker = new QuestionBroker({ respondLive: () => true })
    broker.bind(host)
    const question = open(broker, task.id, "Delete the old uploads folder?")
    const refused = await broker.answer({ questionId: question.id, by: "main", text: "yes" })
    expect(refused).toMatchObject({ ok: false })
    expect((refused as { error: string }).error).toContain("ask_owner")
    expect(getQuestion(question.id)).toMatchObject({ state: "escalated" })
    expect(broker.escalate({ questionId: question.id, question: "Delete uploads/?" })).toMatchObject({ ok: true })
    expect(await broker.answer({ questionId: question.id, by: "main", text: "yes", rationale: "the owner said yes" })).toMatchObject({ ok: true })
    // The owner answers from the card without any of that.
    const other = open(broker, task.id, "Publish the release now?")
    expect(await broker.answer({ questionId: other.id, by: "owner", text: "yes" })).toMatchObject({ ok: true })
  })

  it("resolves the waiting turn live, logs the decision, and the first answer wins", async () => {
    const task = await makeTask("Answer live")
    const { host } = fakeHost()
    const respondLive = vi.fn(() => true)
    const broker = new QuestionBroker({ respondLive })
    broker.bind(host)
    const question = open(broker, task.id, "Which package manager?", { questions: q("Which package manager?", ["pnpm", "npm"]) })
    const first = await broker.answer({ questionId: question.id, by: "main", text: "pnpm", rationale: "the repo has a pnpm lockfile" })
    expect(first).toMatchObject({ ok: true, delivered: "live" })
    expect(respondLive).toHaveBeenCalledWith(question.toolUseId, { approved: true, updatedInput: expect.objectContaining({ answers: { "Which package manager?": "pnpm" } }) })
    expect(getQuestion(question.id)).toMatchObject({ state: "answered", answeredBy: "main", rationale: "the repo has a pnpm lockfile" })
    const late = await broker.answer({ questionId: question.id, by: "owner", text: "npm" })
    expect(late).toMatchObject({ ok: false })
    expect((late as { error: string }).error).toContain("already answered")
    expect(respondLive).toHaveBeenCalledTimes(1)
  })

  it("the owner answering from the card first closes the question for the main agent", async () => {
    const task = await makeTask("Owner first")
    const { host } = fakeHost()
    const broker = new QuestionBroker({ respondLive: () => true })
    broker.bind(host)
    const question = open(broker, task.id, "Rename the helper?")
    broker.closed({ toolUseId: question.toolUseId!, subChatId: task.taskSubChatId!, outcome: "answered", decision: { approved: true, updatedInput: { answers: { "Rename the helper?": "yes" } } } })
    expect(getQuestion(question.id)).toMatchObject({ state: "answered", answeredBy: "owner" })
    expect(await broker.answer({ questionId: question.id, by: "main", text: "no" })).toMatchObject({ ok: false })
  })

  it("an answer to a question whose turn ended reaches the task as an after-turn message; a failed delivery reopens it", async () => {
    const task = await makeTask("Orphan")
    const { host, calls } = fakeHost()
    const broker = new QuestionBroker({ respondLive: () => false })
    broker.bind(host)
    const question = open(broker, task.id, "Which port should the dev server use?")
    broker.closed({ toolUseId: question.toolUseId!, subChatId: task.taskSubChatId!, outcome: "expired-stop" })
    expect(getQuestion(question.id)!.state).toBe("orphaned")
    host.failSend = true
    const failed = await broker.answer({ questionId: question.id, by: "main", text: "3001" })
    expect(failed).toMatchObject({ ok: false })
    expect(getQuestion(question.id)!.state).toBe("orphaned")
    host.failSend = false
    const done = await broker.answer({ questionId: question.id, by: "main", text: "3001", rationale: "free port" })
    expect(done).toMatchObject({ ok: true, delivered: "message" })
    expect(calls.sent).toHaveLength(1)
    expect(calls.sent[0].text).toContain("Which port should the dev server use?")
    expect(calls.sent[0].text).toContain("3001")
    expect(calls.sent[0].origin).toMatchObject({ kind: "agent", from: "main chat" })
  })

  it("an answer to a question that was closed meanwhile is not lost: it reaches the task as a message and says so", async () => {
    const task = await makeTask("Closed answer")
    const { host, calls } = fakeHost()
    const broker = new QuestionBroker({ respondLive: () => false })
    broker.bind(host)
    const question = open(broker, task.id, "Which port should the dev server use?")
    broker.closed({ toolUseId: question.toolUseId!, subChatId: task.taskSubChatId!, outcome: "skipped" })
    expect(getQuestion(question.id)!.state).toBe("cancelled")
    const late = await broker.answer({ questionId: question.id, by: "main", text: "3002", rationale: "free port" })
    expect(late).toMatchObject({ ok: true, delivered: "message_closed" })
    expect(calls.sent).toHaveLength(1)
    expect(calls.sent[0].text).toContain("already closed")
    expect(calls.sent[0].text).toContain("3002")
    // A retry of the late answer is refused: the task got it once.
    expect(await broker.answer({ questionId: question.id, by: "main", text: "3002" })).toMatchObject({ ok: false })
    expect(calls.sent).toHaveLength(1)
    // A question someone answered stays answered once: no second message.
    const done = open(broker, task.id, "Use tabs?")
    await broker.answer({ questionId: done.id, by: "owner", text: "yes" })
    expect(await broker.answer({ questionId: done.id, by: "main", text: "no" })).toMatchObject({ ok: false })
    expect(calls.sent).toHaveLength(2)
  })

  it("approving a plan-mode exit by lead: normal risk, routed to main, and \"approve\" picks the option", async () => {
    const task = await makeTask("Plan exit")
    const { host } = fakeHost()
    const respondLive = vi.fn(() => true)
    const broker = new QuestionBroker({ respondLive })
    broker.bind(host)
    const labels = ["Yes, restore previous mode (auto)", "Yes, and auto-accept edits", "No, keep planning"]
    const question = open(broker, task.id, "## Plan\nPay the invoice stub and delete the old page.", { source: "acp_permission", questions: q("## Plan\nPay the invoice stub and delete the old page.", labels) })
    expect(getQuestion(question.id)).toMatchObject({ routedTo: "main", risk: "normal", state: "open" })
    expect(await broker.answer({ questionId: question.id, by: "main", text: "approved" })).toMatchObject({ ok: true, delivered: "live" })
    expect(respondLive).toHaveBeenCalledWith(question.toolUseId, { approved: true, updatedInput: expect.objectContaining({ answers: { "## Plan\nPay the invoice stub and delete the old page.": labels[0] } }) })
  })

  it("a qualified approval is passed on as the lead's words, not turned into the first Yes option", () => {
    const stored = { question: "Run the migration?", options: [{ label: "Yes, on production" }, { label: "No" }] }
    expect(matchOption(stored, "ok but only on staging")).toBe("ok but only on staging")
    expect(matchOption(stored, "да, но сначала сделай бэкап")).toBe("да, но сначала сделай бэкап")
    expect(matchOption(stored, "ok")).toBe("ok")
    expect(matchOption(stored, "a")).toBe("a")
    expect(matchOption(stored, "no")).toBe("No")
    expect(matchOption(stored, "2")).toBe("No")
    const plan = { question: "## Plan", options: ["Yes, restore previous mode (auto)", "Yes, and auto-accept edits", "No, keep planning"].map((label) => ({ label })) }
    expect(matchOption(plan, "approved")).toBe("Yes, restore previous mode (auto)")
    expect(matchOption(plan, "approved, but keep edits small")).toBe("approved, but keep edits small")
  })

  it("maps how the engine's wait ended: skipped and continue-timeouts close it, a stop-timeout or cancel orphans it", async () => {
    const task = await makeTask("Closed outcomes")
    const { host } = fakeHost()
    const broker = new QuestionBroker()
    broker.bind(host)
    const outcomes = { skipped: "cancelled", "expired-continue": "cancelled", "expired-stop": "orphaned", cancelled: "orphaned" } as const
    for (const [outcome, expected] of Object.entries(outcomes)) {
      const question = open(broker, task.id, `Question for ${outcome}?`)
      broker.closed({ toolUseId: question.toolUseId!, subChatId: task.taskSubChatId!, outcome: outcome as keyof typeof outcomes })
      expect(getQuestion(question.id)!.state).toBe(expected)
    }
  })

  it("escalates to the owner when the main agent does not act before the deadline, once", async () => {
    const task = await makeTask("Deadline")
    const { host, calls } = fakeHost()
    let now = 5_000_000
    const broker = new QuestionBroker({ now: () => now, mainDeadlineMs: () => 600_000 })
    broker.bind(host)
    const waiting = open(broker, task.id, "Add a loading spinner?")
    const answered = open(broker, task.id, "Use semicolons?")
    await broker.answer({ questionId: answered.id, by: "main", text: "no" })
    // (Other tests leave questions in this shared database: look at this task's only.)
    const mine = (rows: Array<{ taskId: string; id: string }>) => rows.filter((item) => item.taskId === task.id)
    now += 599_000
    expect(mine(broker.expireDue())).toEqual([])
    now += 2_000
    const escalated = mine(broker.expireDue())
    expect(escalated.map((item) => item.id)).toEqual([waiting.id])
    expect(getQuestion(waiting.id)).toMatchObject({ state: "escalated", routedTo: "owner", escalatedAt: now })
    expect(calls.status.some((line) => line.includes("Add a loading spinner?"))).toBe(true)
    expect(mine(broker.expireDue())).toEqual([])
  })

  it("autonomous mode: a hard-rule question goes to the main agent, who may answer it, with a rationale", async () => {
    const task = await makeTask("Autonomous a")
    const { host, calls } = fakeHost()
    const broker = new QuestionBroker({ routing: () => "autonomous", respondLive: () => true })
    broker.bind(host)
    const question = open(broker, task.id, "Should I buy the paid plan?")
    expect(getQuestion(question.id)).toMatchObject({ state: "open", routedTo: "main", risk: "high", riskReasons: ["money"] })
    expect(calls.main[0]).toMatchObject({ decision: true, questionId: question.id })
    expect(calls.main[0].text).toContain("Question mode: AUTONOMOUS")
    expect(calls.main[0].text).toContain("physically cannot supply")
    expect(calls.status).toEqual([])
    const bare = await broker.answer({ questionId: question.id, by: "main", text: "yes" })
    expect(bare).toMatchObject({ ok: false })
    expect((bare as { error: string }).error).toContain("rationale")
    expect(await broker.answer({ questionId: question.id, by: "main", text: "yes", rationale: "cheapest plan, reversible monthly" })).toMatchObject({ ok: true })
    expect(getQuestion(question.id)).toMatchObject({ state: "answered", answeredBy: "main", rationale: "cheapest plan, reversible monthly" })
  })

  it("autonomous mode: the deadline wakes the main agent again, never the owner; ask_owner still works for a password", async () => {
    const task = await makeTask("Autonomous b")
    const { host, calls } = fakeHost()
    let now = 7_000_000
    const broker = new QuestionBroker({ now: () => now, mainDeadlineMs: () => 600_000, routing: () => "autonomous" })
    broker.bind(host)
    const waiting = open(broker, task.id, "Which admin password should I use?")
    const mine = (rows: Array<{ taskId: string }>) => rows.filter((item) => item.taskId === task.id)
    const told = () => calls.main.filter((row: { taskId: string }) => row.taskId === task.id).length
    expect(told()).toBe(1)
    now += 601_000
    expect(mine(broker.expireDue())).toEqual([])
    expect(getQuestion(waiting.id)).toMatchObject({ state: "open", routedTo: "main", mainDeadlineAt: now + 600_000 })
    expect(told()).toBe(2)
    expect(calls.main[calls.main.length - 1]).toMatchObject({ decision: true, dedupeKey: `question-reminder:${waiting.id}` })
    expect(calls.main[calls.main.length - 1].text).toContain("REMINDER")
    expect(calls.status).toEqual([])
    now += 100_000
    broker.expireDue()
    expect(told()).toBe(2)
    expect(broker.escalate({ questionId: waiting.id, question: "Please enter the admin password", whyBlocking: "needs the 2FA code" })).toMatchObject({ ok: true })
    expect(getQuestion(waiting.id)).toMatchObject({ state: "escalated", routedTo: "owner" })
  })

  it("the other modes keep their deadline behaviour: main-first escalates, always-owner never waits for the main agent", async () => {
    const task = await makeTask("Modes deadline")
    const { host } = fakeHost()
    let now = 9_000_000
    const broker = new QuestionBroker({ now: () => now, mainDeadlineMs: () => 60_000, routing: () => "main-first" })
    broker.bind(host)
    const waiting = open(broker, task.id, "Add a favicon?")
    now += 61_000
    expect(broker.expireDue().map((item) => item.id)).toContain(waiting.id)
    const owner = new QuestionBroker({ routing: () => "always-owner" })
    owner.bind(host)
    expect(open(owner, task.id, "Add a footer?")).toMatchObject({ routedTo: "owner", mainDeadlineAt: null })
  })

  it("ask_owner hands the question to the owner with one concrete question and the reason it blocks", async () => {
    const task = await makeTask("Ask owner")
    const { host } = fakeHost()
    const broker = new QuestionBroker()
    broker.bind(host)
    const question = open(broker, task.id, "Which brand color?")
    const result = broker.escalate({ questionId: question.id, question: "Use the blue from the logo or the new green?", whyBlocking: "every screen takes it", options: ["blue", "green"] })
    expect(result.ok).toBe(true)
    expect(getQuestion(question.id)).toMatchObject({ state: "escalated", routedTo: "owner", ownerQuestion: { question: "Use the blue from the logo or the new green?", whyBlocking: "every screen takes it", options: ["blue", "green"] } })
    expect(broker.escalate({ questionId: question.id, question: "  " })).toMatchObject({ ok: false })
  })

  it("keeps a searchable decision log of answered questions", async () => {
    const task = await makeTask("Decision log")
    const { host } = fakeHost()
    const broker = new QuestionBroker({ respondLive: () => true })
    broker.bind(host)
    const a = open(broker, task.id, "Which formatter do we use for the zorbleflux module?")
    await broker.answer({ questionId: a.id, by: "main", text: "prettier", rationale: "matches the rest of the repo" })
    open(broker, task.id, "Which zorbleflux linter?")
    const found = runQuestionsAction({ query: "zorbleflux" }, orchestratorChatId) as { decisions: Array<{ id: string; rationale: string }> }
    expect(found.decisions.map((item) => item.id)).toEqual([a.id])
    expect(found.decisions[0]!.rationale).toBe("matches the rest of the repo")
    expect((runQuestionsAction({ query: "matches the rest" }, orchestratorChatId) as { decisions: unknown[] }).decisions).toHaveLength(1)
  })

  it("engine hooks: the question is stored before the card, an owner answer closes it, an abort drops it so no answer is lost silently", async () => {
    const task = await makeTask("Hooks")
    const { host } = fakeHost()
    const broker = new QuestionBroker()
    broker.bind(host)
    installQuestionHooks(broker)
    const emitted: any[] = []
    const first = askOwnerQuestion({ subChatId: task.taskSubChatId!, toolUseId: "hook-1", questions: q("Use the new API?"), emit: (chunk) => { emitted.push(chunk); expect(getQuestion(broker.byToolUse("hook-1")!.id)).toBeTruthy() }, wait: () => ({ mode: "unlimited", timeoutMs: null, onTimeout: "stop" }) })
    expect(emitted[0]).toMatchObject({ type: "ask-user-question", toolUseId: "hook-1" })
    expect(respondToolApproval({ toolUseId: "hook-1", approved: true, updatedInput: { answers: { "Use the new API?": "yes" } } })).toBe(true)
    expect((await first).approved).toBe(true)
    expect(broker.byToolUse("hook-1")).toMatchObject({ state: "answered", answeredBy: "owner" })

    const controller = new AbortController()
    const second = askOwnerQuestion({ subChatId: task.taskSubChatId!, toolUseId: "hook-2", questions: q("Keep the old route?"), emit: () => {}, wait: () => ({ mode: "unlimited", timeoutMs: null, onTimeout: "stop" }), signal: controller.signal })
    controller.abort()
    expect(await second).toMatchObject({ approved: false })
    // The turn is gone: the owner's answer must not be reported delivered, and the question stays answerable as a message.
    expect(respondToolApproval({ toolUseId: "hook-2", approved: true, updatedInput: { answers: {} } })).toBe(false)
    expect(broker.byToolUse("hook-2")!.state).toBe("orphaned")
    setQuestionHooks(null)
  })

  it("a subagent outside a project task gets no card and is told nobody can answer", async () => {
    const { host } = fakeHost()
    const broker = new QuestionBroker()
    broker.bind(host)
    installQuestionHooks(broker)
    const emit = vi.fn()
    const result = await askOwnerQuestion({ subChatId: "child:no-such-run", toolUseId: "child-1", questions: q("Which flag?"), emit, source: "child", runId: "no-such-run" })
    expect(result.approved).toBe(false)
    expect(result.message).toContain("safest reversible default")
    expect(emit).not.toHaveBeenCalled()
    setQuestionHooks(null)
  })

  it("lists, answers and escalates through the project_tasks actions, only within the project", async () => {
    const task = await makeTask("Actions")
    const { questionBroker } = await import("../question-broker")
    const { host } = fakeHost()
    questionBroker.bind(host)
    const question = questionBroker.open({ taskId: task.id, source: "child", toolUseId: "act-1", questions: q("Which output folder?") })!
    const listed = runQuestionsAction({ taskId: task.id }, orchestratorChatId) as { pending: Array<{ id: string; routedTo: string; source: string }> }
    expect(listed.pending.map((item) => [item.id, item.routedTo, item.source])).toEqual([[question.id, "main", "child"]])
    expect(await runAnswerAction({ questionId: "nope", text: "x" }, orchestratorChatId)).toMatchObject({ ok: false })
    expect(await runAnswerAction({ questionId: question.id }, orchestratorChatId)).toMatchObject({ ok: false })
    expect(runAskOwnerAction({ questionId: question.id }, orchestratorChatId)).toMatchObject({ ok: false })
    expect(runAskOwnerAction({ questionId: question.id, question: "Output to dist or build?", whyBlocking: "CI reads it" }, orchestratorChatId)).toMatchObject({ ok: true, escalated: true })
    const other = await makeTask("Actions 2")
    const owned = questionBroker.open({ taskId: other.id, source: "ask_user", toolUseId: "act-2", questions: q("Which locale?") })!
    expect(await runAnswerAction({ questionId: owned.id, text: "ru", rationale: "the owner's language" }, orchestratorChatId)).toMatchObject({ ok: true })
  })

  it("reads the tail of a task chat with its tool calls and open question", async () => {
    const task = await makeTask("Tail")
    getDatabase().update(subChats).set({ messages: JSON.stringify([
      { id: "u", role: "user", parts: [{ type: "text", text: "go" }] },
      { id: "a", role: "assistant", parts: [
        { type: "text", text: "Looking." },
        { type: "tool-Read", toolCallId: "1", state: "result", input: { file_path: "/x/a.ts" } },
        { type: "tool-AskUserQuestion", toolCallId: "2", state: "call", input: { questions: [{ question: "Which db?" }] } },
      ] },
    ]) }).where(eq(subChats.id, task.taskSubChatId!)).run()
    const tail = readTaskTail(task.taskSubChatId!) as { recentMessages: Array<{ role: string }>; lastToolCalls: Array<{ tool: string; target?: string; questions?: string[] }> }
    expect(tail.recentMessages.map((message) => message.role)).toEqual(["user", "assistant"])
    expect(tail.lastToolCalls).toEqual([
      expect.objectContaining({ tool: "Read", target: "/x/a.ts", state: "result" }),
      expect.objectContaining({ tool: "AskUserQuestion", questions: ["Which db?"], state: "call" }),
    ])
  })
})

describe.skipIf(!process.versions.electron)("durable orchestrator inbox", () => {
  const update = (title: string) => `[Task update] "${title}" (id-${title}, claude-code) is failed.`

  it("one undelivered row per dedupe key: a repeat replaces the text; a delivered row is not touched", () => {
    const a = enqueueInbox({ orchestratorChatId, kind: "supervisor", text: "first", decision: true, dedupeKey: "k-1" })
    const b = enqueueInbox({ orchestratorChatId, kind: "supervisor", text: "second", decision: false, dedupeKey: "k-1" })
    expect(b.id).toBe(a.id)
    expect(listUndeliveredInbox(orchestratorChatId).filter((row) => row.dedupeKey === "k-1")).toEqual([expect.objectContaining({ text: "second", decision: false })])
    markInboxDelivered([a.id])
    const c = enqueueInbox({ orchestratorChatId, kind: "supervisor", text: "third", decision: true, dedupeKey: "k-1" })
    expect(c.id).not.toBe(a.id)
    markInboxDelivered([c.id])
  })

  it("writes the update before anything runs, and updates arriving in the window become one turn", async () => {
    const engine = fakeEngine()
    const runner = new ProjectTaskRunner({ startTurn: engine.startTurn, coalesceMs: 60, isStreaming: async () => false, broker: new QuestionBroker() })
    runner.notifyOrchestrator(orchestratorChatId, update("coalesce-a"))
    runner.notifyOrchestrator(orchestratorChatId, update("coalesce-b"))
    expect(listUndeliveredInbox(orchestratorChatId).filter((row) => row.text.includes("coalesce-")).length).toBe(2)
    await waitFor(() => engine.orchestratorPrompts.length, (n) => n >= 1)
    expect(engine.orchestratorPrompts).toHaveLength(1)
    expect(engine.orchestratorPrompts[0]).toContain("coalesce-a")
    expect(engine.orchestratorPrompts[0]).toContain("coalesce-b")
    await waitFor(() => listUndeliveredInbox(orchestratorChatId).filter((row) => row.text.includes("coalesce-")).length, (n) => n === 0)
  })

  it("replays after a restart: what an earlier runner never told the main agent is told by the next one", async () => {
    const before = new ProjectTaskRunner({ startTurn: fakeEngine().startTurn, coalesceMs: 60_000, isStreaming: async () => false, broker: new QuestionBroker() })
    before.notifyOrchestrator(orchestratorChatId, update("replayed-1"))
    expect(listUndeliveredInbox(orchestratorChatId).some((row) => row.text.includes("replayed-1"))).toBe(true)
    const engine = fakeEngine()
    const after = new ProjectTaskRunner({ startTurn: engine.startTurn, coalesceMs: 0, isStreaming: async () => false, broker: new QuestionBroker() })
    ;(after as any).replayDurableState()
    await waitFor(() => engine.orchestratorPrompts.length, (n) => n >= 1)
    expect(engine.orchestratorPrompts[0]).toContain("replayed-1")
    await waitFor(() => listUndeliveredInbox(orchestratorChatId).some((row) => row.text.includes("replayed-1")), (left) => !left)
  })

  it("a turn the owner's message took over leaves the updates in the inbox for the next try", async () => {
    const engine = fakeEngine({ orchestrator: async () => ({ failed: false, errorText: null, cancelled: true }) })
    const runner = new ProjectTaskRunner({ startTurn: engine.startTurn, coalesceMs: 0, busyRetryMs: 10_000_000, isStreaming: async () => false, broker: new QuestionBroker() })
    runner.notifyOrchestrator(orchestratorChatId, update("interrupted-1"))
    await waitFor(() => engine.orchestratorPrompts.length, (n) => n >= 1)
    await new Promise((r) => setTimeout(r, 80))
    expect(listUndeliveredInbox(orchestratorChatId).some((row) => row.text.includes("interrupted-1"))).toBe(true)
    runner.stop()
    markInboxDelivered(listUndeliveredInbox(orchestratorChatId).map((row) => row.id))
  })

  it("a facts-only row is told with the next turn but never starts one", async () => {
    const engine = fakeEngine()
    const runner = new ProjectTaskRunner({ startTurn: engine.startTurn, coalesceMs: 0, isStreaming: async () => false, broker: new QuestionBroker() })
    runner.notifyOrchestrator(orchestratorChatId, update("digest-only"), { decision: false })
    await new Promise((r) => setTimeout(r, 80))
    expect(engine.orchestratorPrompts).toEqual([])
    runner.notifyOrchestrator(orchestratorChatId, update("digest-wake"))
    await waitFor(() => engine.orchestratorPrompts.length, (n) => n >= 1)
    expect(engine.orchestratorPrompts[0]).toContain("digest-wake")
    expect(engine.orchestratorPrompts[0]).toContain("digest-only")
  })
})

describe.skipIf(!process.versions.electron)("runner and the broker", () => {
  it("a question from a task turn wakes the main agent with its text; the task waits for the main agent, not the owner", async () => {
    const broker = new QuestionBroker({ respondLive: () => true })
    let taskId = ""
    const engine = fakeEngine({
      task: async (input, signal) => {
        broker.open({ taskId, subChatId: input.subChatId, source: "ask_user", toolUseId: "wake-1", questions: q("Which database should the task use?", ["sqlite", "postgres"]) })
        input.onChunk?.({ type: "ask-user-question", toolUseId: "wake-1" })
        return hangUntilAbort(input, signal)
      },
    })
    const runner = new ProjectTaskRunner({ startTurn: engine.startTurn, coalesceMs: 0, isStreaming: async () => false, broker })
    const task = await makeTask("Wake main")
    taskId = task.id
    runner.enqueue(task.id)
    await waitFor(() => engine.orchestratorPrompts.length, (n) => n >= 1)
    expect(engine.orchestratorPrompts[0]).toContain("Which database should the task use?")
    expect(engine.orchestratorPrompts[0]).toContain("sqlite | postgres")
    const view = getTaskExecutionView(getTask(task.id)!)
    expect(view).toMatchObject({ status: "needs_input", waitingFor: "main", pendingQuestions: 1, attention: null })
    // Escalated: now it is the owner's, and the card says «Нужен ответ».
    broker.escalate({ questionId: broker.pending({ taskId: task.id })[0]!.id, question: "Postgres or sqlite?" })
    const escalated = getTaskExecutionView(getTask(task.id)!)
    expect(escalated).toMatchObject({ waitingFor: "owner" })
    expect(escalated.attention?.kind).toBe("needs_input")
    await runner.cancelTask(task.id)
    expect(broker.pending({ taskId: task.id })).toEqual([])
  })

  it("a turn that ends with its question unanswered is parked on it, never marked done", async () => {
    const broker = new QuestionBroker()
    let taskId = ""
    const engine = fakeEngine({
      task: async (input) => {
        const question = broker.open({ taskId, subChatId: input.subChatId, source: "ask_user", toolUseId: "park-1", questions: q("Which locale?") })!
        input.onChunk?.({ type: "ask-user-question", toolUseId: "park-1" })
        broker.closed({ toolUseId: question.toolUseId!, subChatId: input.subChatId, outcome: "expired-stop" })
        return { failed: false, errorText: null }
      },
    })
    const runner = new ProjectTaskRunner({ startTurn: engine.startTurn, coalesceMs: 0, isStreaming: async () => false, broker })
    const task = await makeTask("Park on question")
    taskId = task.id
    runner.enqueue(task.id)
    await waitFor(() => engine.taskInputs.length, (n) => n >= 1)
    await new Promise((r) => setTimeout(r, 150))
    const parked = getTask(task.id)!
    expect(parked.status).toBe("needs_input")
    expect(parked.report).toBeNull()
    expect(broker.pending({ taskId: task.id })[0]!.state).toBe("orphaned")
    expect(engine.orchestratorPrompts.every((prompt) => !prompt.includes("is done"))).toBe(true)
  })

  it("queues a message for a running task in the database and delivers it after the turn", async () => {
    let release: (() => void) | null = null
    const engine = fakeEngine({ task: (input) => (engine.taskInputs.length === 1 ? new Promise((resolve) => { release = () => resolve({ failed: false, errorText: null }) }) : Promise.resolve({ failed: false, errorText: null })) })
    const runner = new ProjectTaskRunner({ startTurn: engine.startTurn, coalesceMs: 0, isStreaming: async () => false, broker: new QuestionBroker() })
    const task = await makeTask("Queued message")
    runner.enqueue(task.id)
    await waitFor(() => engine.taskInputs.length, (n) => n >= 1)
    await runner.sendToTask(task.id, "also handle the empty case", "after_turn", { kind: "agent", from: "main chat", status: "info" })
    expect(listPendingMessages(task.id).map((message) => [message.delivery, message.text])).toEqual([["after_turn", "also handle the empty case"]])
    release!()
    await waitFor(() => engine.taskInputs.length, (n) => n >= 2)
    expect(engine.taskInputs[1]!.prompt).toContain("also handle the empty case")
    await waitFor(() => listPendingMessages(task.id).length, (n) => n === 0)
  })

  it("replays messages a restart cut off: the task gets a turn that carries them", async () => {
    const engine = fakeEngine()
    const runner = new ProjectTaskRunner({ startTurn: engine.startTurn, coalesceMs: 0, isStreaming: async () => false, broker: new QuestionBroker() })
    const task = await makeTask("Replay message")
    updateTask(task.id, { status: "needs_input" })
    addPendingMessage({ taskId: task.id, delivery: "interrupt", text: "use the staging key", origin: { kind: "agent", from: "main chat", status: "info" } })
    ;(runner as any).replayDurableState()
    await waitFor(() => engine.taskInputs.length, (n) => n >= 1)
    expect(engine.taskInputs[0]!.prompt).toContain("use the staging key")
    expect(listPendingMessages(task.id)).toEqual([])
  })

  it("reassigns a running task: the turn is stopped without cancelling it, and it continues on the other engine with a handover", async () => {
    const engine = fakeEngine({ task: (input, signal) => (engine.taskInputs.length === 1 ? hangUntilAbort(input, signal) : Promise.resolve({ failed: false, errorText: null })) })
    const runner = new ProjectTaskRunner({ startTurn: engine.startTurn, coalesceMs: 0, isStreaming: async () => false, broker: new QuestionBroker() })
    const task = await makeTask("Reassign me")
    runner.enqueue(task.id)
    await waitFor(() => getTask(task.id)!.status, (status) => status === "running")
    await runner.reassignTask(task.id, { provider: "codex", model: null }, "the tests are in tests/unit")
    await waitFor(() => engine.taskInputs.length, (n) => n >= 2)
    expect(getTask(task.id)!.status).not.toBe("cancelled")
    const second = engine.taskInputs[1]!
    expect(second.provider).toBe("codex")
    expect(second.prompt).toContain("reassigned by the project's main chat")
    expect(second.prompt).toContain("the tests are in tests/unit")
    await expect(runner.reassignTask("missing", { provider: "codex" })).rejects.toThrow(/not found/)
  })

  it("the supervisor tells the main agent once that a critical-path task is silent", async () => {
    const engine = fakeEngine({ task: hangUntilAbort })
    const runner = new ProjectTaskRunner({ startTurn: engine.startTurn, coalesceMs: 60_000, isStreaming: async () => false, broker: new QuestionBroker(), loadHeadroom: async () => new Map() })
    const lead = await makeTask("Critical lead")
    const dependent = await makeTask("Critical dependent", { dependsOn: [lead.id] })
    runner.enqueue(lead.id)
    await waitFor(() => getTask(lead.id)!.status, (status) => status === "running")
    const run = (runner as any).running.get(lead.id)
    run.lastActivity = Date.now() - 8 * 60_000
    updateTask(lead.id, { lastActivityAt: new Date(Date.now() - 8 * 60_000) })
    runner.enqueue(dependent.id)
    await (runner as any).superviseTick(Date.now())
    const rows = () => listUndeliveredInbox(orchestratorChatId).filter((row) => row.kind === "supervisor" && row.text.includes("Critical lead"))
    expect(rows()).toHaveLength(1)
    expect(rows()[0]!.text).toContain("[Supervisor]")
    expect(rows()[0]!.text).toContain("reassign")
    await (runner as any).superviseTick(Date.now())
    expect(rows()).toHaveLength(1)
    await runner.cancelTask(lead.id)
    markInboxDelivered(listUndeliveredInbox(orchestratorChatId).map((row) => row.id))
  })

  it("monitor digests every open task with its question, silence and blockers", async () => {
    const task = await makeTask("Monitored")
    updateTask(task.id, { status: "needs_input" })
    const { questionBroker } = await import("../question-broker")
    const { host } = fakeHost()
    questionBroker.bind(host)
    questionBroker.open({ taskId: task.id, source: "ask_user", toolUseId: "mon-1", questions: q("Which cache?") })
    const result = (await runMonitorAction({ taskId: task.id }, orchestratorChatId, async () => null)) as { tasks: Array<any>; summary: any }
    expect(result.tasks).toHaveLength(1)
    expect(result.tasks[0]).toMatchObject({ id: task.id, status: "needs_input", pendingQuestions: [expect.objectContaining({ routedTo: "main" })] })
    expect(result.summary.waitingForYou).toBe(1)
    expect(listQuestions({ taskId: task.id }).length).toBeGreaterThan(0)
  })
})

describe.skipIf(!process.versions.electron)("project_tasks tool actions", () => {
  it("get returns the open questions and the last tool calls; send refuses to queue behind a question; reassign checks its input", async () => {
    const { runProjectTasksTool } = await import("../tools")
    const { questionBroker } = await import("../question-broker")
    const { host } = fakeHost()
    questionBroker.bind(host)
    const task = await makeTask("Tool actions")
    getDatabase().update(subChats).set({ messages: JSON.stringify([
      { id: "a", role: "assistant", parts: [{ type: "tool-Bash", toolCallId: "1", state: "result", input: { command: "npm test" } }] },
    ]) }).where(eq(subChats.id, task.taskSubChatId!)).run()
    const asked = questionBroker.open({ taskId: task.id, source: "ask_user", toolUseId: "tool-act-1", questions: q("Which fixture set?") })!
    const context = { chatId: orchestratorChatId }

    const got = await runProjectTasksTool({ action: "get", taskId: task.id }, context) as any
    expect(got.ok).toBe(true)
    expect(got.pendingQuestions).toEqual([expect.objectContaining({ id: asked.id, routedTo: "main" })])
    expect(got.lastToolCalls).toEqual([expect.objectContaining({ tool: "Bash", target: "npm test" })])

    const refused = await runProjectTasksTool({ action: "send", taskId: task.id, message: "carry on" }, context) as any
    expect(refused.ok).toBe(false)
    expect(refused.error).toContain(`action=answer {questionId: "${asked.id}"`)

    expect(await runProjectTasksTool({ action: "reassign" }, context)).toMatchObject({ ok: false })
    expect(await runProjectTasksTool({ action: "reassign", provider: "codex" }, context)).toMatchObject({ ok: false })
    expect(await runProjectTasksTool({ action: "reassign", taskId: "missing", provider: "codex" }, context)).toMatchObject({ ok: false, error: "Task not found." })

    const listed = await runProjectTasksTool({ action: "questions", taskId: task.id }, context) as any
    expect(listed.pending.map((item: { id: string }) => item.id)).toEqual([asked.id])
    const monitored = await runProjectTasksTool({ action: "monitor", taskId: task.id }, context) as any
    expect(monitored.tasks[0]).toMatchObject({ id: task.id })
  })
})

describe.skipIf(!process.versions.electron)("a blocked report is a question", () => {
  it("opens one broker row per blocked report, routed by the same rules, and the main agent is told once", async () => {
    const { runTaskReportTool } = await import("../tools")
    const { questionBroker } = await import("../question-broker")
    const { host, calls } = fakeHost()
    questionBroker.bind(host)
    const task = await makeTask("Blocked report")
    const report = { status: "blocked", summary: "Which database engine should the new service use?", nextSteps: ["sqlite", "postgres"] }
    const context = { chatId: task.taskChatId, subChatId: task.taskSubChatId!, runId: undefined as string | null | undefined }
    expect(await runTaskReportTool(report, context)).toMatchObject({ ok: true })
    await runTaskReportTool(report, context)
    const rows = listQuestions({ taskId: task.id })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ source: "report", routedTo: "main", state: "open" })
    expect(calls.main.filter((row) => row.questionId === rows[0]!.id)).toHaveLength(1)
    // A blocker about credentials is the owner's by the hard rules.
    const keyTask = await makeTask("Blocked on a key")
    await runTaskReportTool({ status: "blocked", summary: "I need the API key for the payment provider", nextSteps: [] }, { chatId: keyTask.taskChatId, subChatId: keyTask.taskSubChatId!, runId: undefined })
    expect(listQuestions({ taskId: keyTask.id })[0]).toMatchObject({ routedTo: "owner", risk: "high" })
  })
})
