import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { CLAUDE_EFFORT_LEVELS, claudeEffortOptions, claudeReasoning, claudeReasoningFallback } from "../../../../shared/model-config"
import { CLAUDE_TASK_EFFORTS, claudeTaskEfforts, claudeTaskUltra, taskChatSelection, taskEffortSelection, ultraTaskEffort } from "../../../../shared/task-effort"

/** A Claude task's effort reaches the SDK as `effort` (CLI --effort), one distinct value per level. */
const state = vi.hoisted(() => ({ runs: [] as Array<{ adapter: string; input: any }> }))
vi.mock("../../db", () => ({ chats: {}, projects: {}, subChats: {}, getDatabase: vi.fn() }))
vi.mock("../git", () => ({ getTaskChangedFiles: vi.fn() }))
vi.mock("../repository", () => ({
  getTask: vi.fn(), listTasks: () => [], listTasksWithStatus: () => [], getOrchestratorSubChat: vi.fn(),
  touchTaskActivity: vi.fn(), updateTask: vi.fn(), getSubChatEngine: vi.fn(), setTaskEngine: vi.fn(),
}))
vi.mock("../execution-view", () => ({ getTaskExecutionView: (task: any) => task, getTaskExecutionViews: (tasks: any[]) => tasks }))
vi.mock("../../runs/registry", () => ({
  getRunRegistry: () => ({ attach: () => ({ detach: () => {} }), whenFinished: async () => ({ status: "succeeded" }), cancel: vi.fn() }),
}))
vi.mock("../../runs/engine", () => ({
  startEngineRun: vi.fn(async (adapter: { id: string }, input: any) => {
    state.runs.push({ adapter: adapter.id, input })
    return { runId: `run-${state.runs.length}` }
  }),
}))
vi.mock("../../engines/claude/adapter", () => ({ claudeAdapter: { id: "claude" } }))
vi.mock("../../engines/acp/adapter", () => ({ acpAdapter: { id: "acp" } }))

import { startEngineTurn } from "../runner"

const turn = (overrides: Record<string, unknown>) => startEngineTurn({
  chatId: "task-chat", subChatId: "task-sub", prompt: "do it", provider: "claude-code", mode: "agent", cwd: "/tmp", ...overrides,
} as any)

describe("Claude task effort", () => {
  it("shares one vocabulary with the composer's levels", () => {
    expect(CLAUDE_TASK_EFFORTS).toBe(CLAUDE_EFFORT_LEVELS)
    expect(taskEffortSelection("xhigh")).toEqual({ level: "xhigh", ultra: false })
    expect(taskEffortSelection("ultra")).toEqual({ level: null, ultra: true })
    expect(taskEffortSelection(null)).toBeNull()
    expect(taskEffortSelection("gpt-ish")).toBeNull()
  })

  it("gives each of the five levels its own --effort value through claudeEffortOptions", () => {
    const capability = claudeReasoningFallback("claude-opus-5-5")
    const efforts = CLAUDE_TASK_EFFORTS.map(level => claudeEffortOptions(taskEffortSelection(level), { capability }).effort)
    expect(efforts).toEqual(["low", "medium", "high", "xhigh", "max"])
    // An adaptive model gets the level only, never a thinking budget next to it.
    expect(claudeEffortOptions(taskEffortSelection("max"), { capability })).toEqual({ effort: "max", ultracodeAtLevel: false, fanout: false })
  })

  it("ultra: native ultracode where the model has it, else max plus the fan-out guide", () => {
    const native = { ...claudeReasoningFallback("claude-opus-5-5")!, ultra: "native" as const }
    expect(claudeEffortOptions(taskEffortSelection("ultra"), { capability: native })).toEqual({ effort: "ultracode", ultracodeAtLevel: false, fanout: false })
    expect(claudeEffortOptions(taskEffortSelection("ultra"), { capability: claudeReasoningFallback("claude-opus-5-5") })).toEqual({ effort: "max", ultracodeAtLevel: false, fanout: true })
  })

  it("a budget-only model gets a thinking budget, «off» turns thinking off", () => {
    const toggle = { levels: ["off", "on"] as Array<"off" | "on">, defaultLevel: "on" as const, ultra: null, adaptive: false }
    expect(claudeEffortOptions(taskEffortSelection("high"), { capability: toggle })).toEqual({ ultracodeAtLevel: false, fanout: false, thinkingBudget: 32_000 })
    expect(claudeEffortOptions(taskEffortSelection("off"), { capability: toggle })).toEqual({ ultracodeAtLevel: false, fanout: false, thinkingBudget: 0 })
    expect(claudeTaskEfforts(toggle)).toEqual(["off", "on"])
    expect(claudeTaskUltra(toggle)).toBeNull()
    // Unknown (no discovery): the five levels, ultra by fan-out.
    expect(claudeTaskEfforts(null)).toEqual([...CLAUDE_TASK_EFFORTS])
    expect(claudeTaskUltra(null)).toBe("fanout")
  })

  it("startEngineTurn hands the task's effort to the Claude adapter, and none to an ACP engine", async () => {
    state.runs = []
    for (const effort of CLAUDE_TASK_EFFORTS) await turn({ effort })
    expect(state.runs.map(run => [run.adapter, run.input.effort])).toEqual(CLAUDE_TASK_EFFORTS.map(effort => ["claude", effort]))
    await turn({ effort: null })
    expect(state.runs.at(-1)!.input).not.toHaveProperty("effort")
    await turn({ provider: "codex", model: "gpt-6-luna[high]", effort: "high" })
    expect(state.runs.at(-1)).toMatchObject({ adapter: "acp", input: { model: "gpt-6-luna[high]" } })
    expect(state.runs.at(-1)!.input).not.toHaveProperty("effort")
    expect(state.runs.at(-1)!.input).not.toHaveProperty("reasoning")
    await turn({ effort: "ultra" })
    expect(state.runs.at(-1)).toMatchObject({ adapter: "claude", input: { effort: "ultra" } })
    // Kimi takes the level as its ACP thought-level option.
    await turn({ provider: "kimi", effort: "high" })
    expect(state.runs.at(-1)).toMatchObject({ adapter: "acp", input: { engine: "kimi", reasoning: { level: "high", ultra: false } } })
  })

  it("«Ультракод» with a level reaches every engine: ultra:<level> for Claude and Kimi, the fan-out flag for Codex", async () => {
    state.runs = []
    await turn({ effort: "ultra:low" })
    expect(state.runs.at(-1)).toMatchObject({ adapter: "claude", input: { effort: "ultra:low" } })
    await turn({ provider: "kimi", effort: "ultra:low" })
    expect(state.runs.at(-1)).toMatchObject({ adapter: "acp", input: { engine: "kimi", reasoning: { level: "low", ultra: true } } })
    // Codex without [ultra]: the level is in the id, the selection only switches the fan-out guide on.
    await turn({ provider: "codex", model: "gpt-5.6-terra[high]", effort: "ultra" })
    expect(state.runs.at(-1)).toMatchObject({ adapter: "acp", input: { model: "gpt-5.6-terra[high]", reasoning: { level: null, ultra: true } } })
    // A stored word no engine knows is not sent at all.
    await turn({ effort: "ultra:" })
    expect(state.runs.at(-1)!.input).not.toHaveProperty("effort")
  })

  it("the chosen level under «Ультракод» is what Claude runs at, as in a chat with the same choice", () => {
    const fanout = claudeReasoningFallback("claude-sonnet-5-5")!
    const native = { ...claudeReasoningFallback("claude-opus-5-5")!, ultra: "native" as const }
    // Was: {effort: max, fanout} and --effort ultracode (xhigh): the level was dropped.
    expect(claudeEffortOptions(taskEffortSelection("ultra:low"), { capability: fanout })).toEqual({ effort: "low", ultracodeAtLevel: false, fanout: true })
    expect(claudeEffortOptions(taskEffortSelection("ultra:low"), { capability: fanout })).toEqual(claudeEffortOptions({ level: "low", ultra: true }, { capability: fanout }))
    expect(claudeEffortOptions(taskEffortSelection("ultra:high"), { capability: native })).toEqual({ effort: "high", ultracodeAtLevel: true, fanout: false })
    expect(taskEffortSelection("ultra:high")).toEqual({ level: "high", ultra: true })
    expect(taskEffortSelection("ultra:")).toBeNull()
    expect(taskEffortSelection("ultra:ultra")).toBeNull()
    expect(taskEffortSelection("ultra:turbo")).toBeNull()
    expect(ultraTaskEffort("high")).toBe("ultra:high")
    expect(ultraTaskEffort(null)).toBe("ultra")
  })

  it("a level the model does not take is lowered to one it has, never sent as is", () => {
    // claude-sonnet-4-6 has no xhigh (the CLI applies high): the request names the real level.
    const older = claudeReasoningFallback("claude-sonnet-4-6")
    expect(claudeEffortOptions(taskEffortSelection("xhigh"), { capability: older })).toEqual({ effort: "high", ultracodeAtLevel: false, fanout: false })
    expect(claudeEffortOptions(taskEffortSelection("ultra:xhigh"), { capability: older })).toEqual({ effort: "high", ultracodeAtLevel: false, fanout: true })
    expect(claudeEffortOptions(taskEffortSelection("max"), { capability: older }).effort).toBe("max")
    // Unknown model: the level is sent as asked (the CLI decides).
    expect(claudeEffortOptions(taskEffortSelection("xhigh"), { capability: null }).effort).toBe("xhigh")
    // claude-haiku-4-5 is budget-only in the table: on/off, no effort and no ultra.
    const haiku = claudeReasoningFallback("claude-haiku-4-5")
    expect(haiku).toEqual({ levels: ["off", "on"], defaultLevel: "on", ultra: null, adaptive: false })
    expect(claudeReasoning({ id: "claude-haiku-4-5" }, { ultracodeAvailable: true })).toEqual(haiku)
    expect(claudeEffortOptions(taskEffortSelection("high"), { capability: haiku })).toEqual({ ultracodeAtLevel: false, fanout: false, thinkingBudget: 32_000 })
    expect(claudeEffortOptions(taskEffortSelection("off"), { capability: haiku })).toEqual({ ultracodeAtLevel: false, fanout: false, thinkingBudget: 0 })
    expect(claudeTaskEfforts(haiku)).toEqual(["off", "on"])
    expect(claudeTaskUltra(haiku)).toBeNull()
  })

  it("a task chat's stored effort is the default of turns typed into it", () => {
    const task = { taskSubChatId: "task-sub", provider: "claude-code", model: "opus", effort: "ultra:high" }
    expect(taskChatSelection(task, "task-sub", "claude-code")).toEqual({ level: "high", ultra: true })
    // Another sub-chat of that chat, another provider, no effort or no task: nothing.
    expect(taskChatSelection(task, "other-sub", "claude-code")).toBeUndefined()
    expect(taskChatSelection(task, "task-sub", "kimi")).toBeUndefined()
    expect(taskChatSelection({ ...task, effort: null }, "task-sub", "claude-code")).toBeUndefined()
    expect(taskChatSelection(null, "task-sub", "claude-code")).toBeUndefined()
    // Codex carries the level in its id; only a fanned-out «Ультракод» is a selection.
    expect(taskChatSelection({ taskSubChatId: "s", provider: "codex", model: "gpt-6-luna[high]", effort: "high" }, "s", "codex")).toBeUndefined()
    expect(taskChatSelection({ taskSubChatId: "s", provider: "codex", model: "gpt-6-luna[ultra]", effort: "ultra" }, "s", "codex")).toBeUndefined()
    expect(taskChatSelection({ taskSubChatId: "s", provider: "codex", model: "gpt-5.6-terra[high]", effort: "ultra" }, "s", "codex")).toEqual({ level: null, ultra: true })
    expect(taskChatSelection({ taskSubChatId: null, provider: "kimi", model: null, effort: "low" }, "any", "kimi")).toEqual({ level: "low", ultra: false })
  })

  it("the Claude adapter keeps `effort` through its input schema and passes it to query()", () => {
    // Loading the adapter starts provider runtimes; the wiring is checked in its source.
    const root = resolve(import.meta.dirname, "../../../../..")
    const source = readFileSync(join(root, "src/main/lib/engines/claude/adapter.ts"), "utf8")
    expect(source).toMatch(/effort: z\.string\(\)\.max\(TASK_EFFORT_MAX_LENGTH\)\.refine\(isTaskEffort, [^)]*\)\.optional\(\)/)
    // One path: the task's effort wins over the chat's selection, then the task chat's stored effort; one claudeEffortOptions call per turn.
    expect(source).toContain("const selection = taskEffortSelection(input.effort) ?? input.reasoning ?? taskChatReasoning(input.chatId, input.subChatId, CLAUDE_PROVIDER)")
    expect(source.match(/\.\.\.\(effort\.effort && \{ effort: effort\.effort \}\)/g)).toHaveLength(1)
    // A managed Task child maps its own effort the same way.
    expect(source).toContain("const selection = secrets.customModel ? null : taskEffortSelection(input.effort)")
  })
})
