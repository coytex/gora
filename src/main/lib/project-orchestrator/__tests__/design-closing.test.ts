import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The design layer's hold on a task, through the real `task_report` tool and the real `updateTask`:
 *   - a task that claimed a screen (or was given one by plan_build) cannot report «completed» while the screen has blocking violations;
 *   - the claim is released by itself when the task is done, failed or cancelled, whichever way its status changes.
 * Only the surroundings are stubbed (the task row, the run registry, the runner); the gate and the status hook are the product's own.
 */
const state = vi.hoisted(() => ({
  kv: null as any,
  root: "",
  row: null as any,
  sets: [] as any[],
  info: null as null | { projectId: string; root: string; projectPath: string },
}))

vi.mock("../../db", async (orig) => {
  const actual = await orig<typeof import("../../db")>()
  const fakeDb = {
    update: () => ({
      set: (values: any) => ({
        where: () => ({
          returning: () => ({
            get: () => {
              state.sets.push(values)
              state.row = { ...state.row, ...(values.status ? { status: values.status } : {}), ...(values.report !== undefined ? { report: values.report } : {}) }
              return state.row
            },
          }),
        }),
      }),
    }),
  }
  return { ...actual, getSqlite: () => state.kv, getDatabase: () => fakeDb }
})
vi.mock("../../structure/tool-run", async (orig) => ({ ...(await orig<typeof import("../../structure/tool-run")>()), resolveChatInfo: () => state.info, isEnabledFor: () => true }))
vi.mock("ai", () => ({ tool: (definition: any) => definition }))
vi.mock("../git", () => ({ applyIntegration: vi.fn(), previewIntegration: vi.fn() }))
vi.mock("../../runs/registry", () => ({ getRunRegistry: () => ({ activeForSubChat: () => null, get: () => undefined }) }))
vi.mock("../../models/config", () => ({ resolvePurpose: vi.fn(async () => null) }))
vi.mock("../../subagents/catalog", () => ({ getSubagentCatalog: vi.fn(async () => ({ providers: [] })) }))
vi.mock("../attention-marks", () => ({
  isTaskCancelledByAgent: () => false, markTaskCancelledByAgent: vi.fn(), setTaskWaiting: vi.fn(), clearTaskWaiting: vi.fn(), loadTaskBaseCommit: () => null,
}))
vi.mock("../execution-view", () => ({
  getTaskExecutionView: (task: any) => ({ ...task, execution: { currentRunId: null, activeRunIds: [], reportIsCurrent: false } }),
  getTaskExecutionViews: (tasks: any[]) => tasks,
}))
vi.mock("../runner", () => ({
  TaskCancelledError: class extends Error {},
  requestWakeOnDone: vi.fn(),
  projectTaskRunner: { onReportSubmitted: vi.fn() },
}))
vi.mock("../question-broker", () => ({ questionBroker: { open: vi.fn(), closeTask: vi.fn() } }))

import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { memoryKv } from "../../structure/__tests__/memory-kv"
import { brandFixture, canon, componentFixture, screenFixture } from "../../design/__tests__/helpers"
import { claimScreens, loadClaims } from "../../design/profile-store"
import { registerDesignTask } from "../../design/pipeline/state"
import { writeDesignFile } from "../../design/store"
import { updateTask } from "../repository"
import { runTaskReportTool } from "../tools"

const S = "screen:web/orders.list"
const CHAT = "task-chat-1"
const NOW = Date.now()
const report = (status: "completed" | "partial" | "blocked") => ({ status, summary: "did the screen", filesChanged: ["src/orders.tsx"], tests: [], nextSteps: [] })

/** A screen that breaks a blocking rule: its error state is not described. */
const brokenScreen = () => screenFixture("orders.list", { states: [{ id: "ready" }] })
const goodScreen = () => screenFixture("orders.list")

async function writeScreen(value: Record<string, unknown>) {
  await writeDesignFile(state.root, "screens/web/orders.list.json", canon("screen", value))
}

beforeEach(async () => {
  state.kv = memoryKv()
  state.root = mkdtempSync(join(tmpdir(), "design-closing-"))
  state.sets = []
  state.info = { projectId: "p1", root: state.root, projectPath: "/project-main" }
  state.row = {
    id: "task-1", projectId: "p1", orchestratorChatId: "main-chat", taskChatId: CHAT, taskSubChatId: "sub-1", title: "Design: screen orders", brief: JSON.stringify({ objective: "o" }),
    scopePaths: "[]", dependsOn: "[]", provider: "claude-code", model: null, agentId: null, effort: null, mode: "agent", status: "running", report: null, lastError: null,
    revision: 1, createdAt: new Date(NOW), updatedAt: new Date(NOW), startedAt: new Date(NOW), finishedAt: null, lastActivityAt: null, idempotencyKey: "design-build:screen:web-orders.list:aaaaaaaaaa",
  }
  await writeDesignFile(state.root, "brand.json", canon("brand", brandFixture()))
  await writeDesignFile(state.root, "components/button.json", canon("component", componentFixture()))
})
afterEach(() => rmSync(state.root, { recursive: true, force: true }))

// the product's task lookup is replaced for the report tool only: it reads the task by chat from the fake row
vi.mock("../repository", async (orig) => ({
  ...(await orig<typeof import("../repository")>()),
  getTaskByChat: (chatId: string) => (state.row?.taskChatId === chatId ? { ...state.row, brief: { objective: "o", inputFiles: [], constraints: [], successCriteria: [] }, scopePaths: [], dependsOn: [], report: null } : null),
}))

describe("closing a task that holds a screen", () => {
  it("refuses «completed» while the claimed screen has blocking violations, accepts «partial», and accepts «completed» once the screen is fixed", async () => {
    await writeScreen(brokenScreen())
    claimScreens("p1", CHAT, [S], undefined, NOW, state.kv)
    const refused = (await runTaskReportTool(report("completed"), { chatId: CHAT, subChatId: "sub-1" } as never)) as any
    expect(refused.ok).toBe(false)
    expect(refused.error).toMatch(/cannot report completed/)
    expect(refused.error).toContain(S)
    expect(refused.violations.length).toBeGreaterThan(0)
    expect(refused.screens).toEqual([S])
    expect(state.sets.some((v) => v.report !== undefined)).toBe(false)

    // honest «partial» is allowed: the gate stops false «done», not an honest report
    const partial = (await runTaskReportTool(report("partial"), { chatId: CHAT, subChatId: "sub-1" } as never)) as any
    expect(partial).toMatchObject({ ok: true, recorded: true, status: "partial" })

    await writeScreen(goodScreen())
    const done = (await runTaskReportTool(report("completed"), { chatId: CHAT, subChatId: "sub-1" } as never)) as any
    expect(done).toMatchObject({ ok: true, recorded: true, status: "completed" })
  })

  it("holds a task to the screen plan_build made for it even when the agent never claimed it", async () => {
    await writeScreen(brokenScreen())
    registerDesignTask("p1", { key: state.row.idempotencyKey, taskId: "task-1", taskChatId: CHAT, kind: "screen", screen: S, status: "running", at: NOW }, state.kv)
    expect(loadClaims("p1", NOW, state.kv)).toEqual([])
    const refused = (await runTaskReportTool(report("completed"), { chatId: CHAT, subChatId: "sub-1" } as never)) as any
    expect(refused.ok).toBe(false)
    expect(refused.error).toMatch(/assigned to this task/)
    expect(refused.screens).toEqual([S])
  })

  it("does not touch a task that holds nothing and was given nothing", async () => {
    await writeScreen(brokenScreen())
    const done = (await runTaskReportTool(report("completed"), { chatId: CHAT, subChatId: "sub-1" } as never)) as any
    expect(done).toMatchObject({ ok: true, recorded: true })
  })

  it("lets a task report completed for a screen that only warns", async () => {
    // an extra component the screen does not use is not a screen violation; the good screen has no blocking finding
    await writeScreen(goodScreen())
    claimScreens("p1", CHAT, [S], undefined, NOW, state.kv)
    const done = (await runTaskReportTool(report("completed"), { chatId: CHAT, subChatId: "sub-1" } as never)) as any
    expect(done.ok).toBe(true)
  })
})

describe("the screen is released when its task ends", () => {
  const status = (to: string) => updateTask("task-1", { status: to as never })

  it("releases on done, on cancelled and on failed; not while the task still runs or waits for an answer", async () => {
    for (const ended of ["done", "cancelled", "failed"]) {
      claimScreens("p1", CHAT, [S], undefined, NOW, state.kv)
      status("running")
      status("needs_input")
      status("stalled")
      expect(loadClaims("p1", NOW, state.kv).map((c) => c.key)).toEqual([S])
      status(ended)
      expect(loadClaims("p1", NOW, state.kv)).toEqual([])
    }
  })

  it("releases only what this task's chat claimed: another agent's claim stays", async () => {
    claimScreens("p1", CHAT, [S], undefined, NOW, state.kv)
    claimScreens("p1", "someone-else", ["screen:web/other"], undefined, NOW, state.kv)
    status("cancelled")
    expect(loadClaims("p1", NOW, state.kv).map((c) => [c.key, c.by])).toEqual([["screen:web/other", "someone-else"]])
  })

  it("the completed report path then done: the screen is free right after the task is done", async () => {
    await writeScreen(goodScreen())
    claimScreens("p1", CHAT, [S], undefined, NOW, state.kv)
    expect(((await runTaskReportTool(report("completed"), { chatId: CHAT, subChatId: "sub-1" } as never)) as any).ok).toBe(true)
    expect(loadClaims("p1", NOW, state.kv)).toHaveLength(1) // still held until the runner finishes the task
    status("done")
    expect(loadClaims("p1", NOW, state.kv)).toEqual([])
  })

  it("keeps the registry's task status in step, which is what «in progress» reads", async () => {
    registerDesignTask("p1", { key: state.row.idempotencyKey, taskId: "task-1", taskChatId: CHAT, kind: "screen", screen: S, status: "queued", at: NOW }, state.kv)
    status("running")
    const { loadDesignTasks } = await import("../../design/pipeline/state")
    expect(loadDesignTasks("p1", state.kv)[0]!.status).toBe("running")
    status("done")
    expect(loadDesignTasks("p1", state.kv)[0]!.status).toBe("done")
  })

  it("never lets a failure in the hook stop a status change", async () => {
    const saved = state.kv
    state.kv = { prepare: () => { throw new Error("kv gone") } }
    expect(() => status("cancelled")).not.toThrow()
    state.kv = saved
  })
})
