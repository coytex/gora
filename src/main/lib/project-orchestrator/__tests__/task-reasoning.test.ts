import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"

/** A turn typed into a task chat runs at the task's stored effort (the runner's own turns pass it themselves). */
const state = vi.hoisted(() => ({ task: null as any, fails: false }))
vi.mock("../repository", () => ({
  getTaskByChat: (chatId: string) => {
    if (state.fails) throw new Error("Database is closed")
    return chatId === "task-chat" ? state.task : null
  },
}))

import { taskChatReasoning } from "../task-reasoning"

beforeEach(() => {
  state.fails = false
  state.task = { taskSubChatId: "task-sub", provider: "claude-code", model: "opus", effort: "xhigh" }
})

describe("the task's effort as its chat's default", () => {
  it("applies in the task's own sub-chat on the task's provider", () => {
    expect(taskChatReasoning("task-chat", "task-sub", "claude-code")).toEqual({ level: "xhigh", ultra: false })
    state.task.effort = "ultra:high"
    expect(taskChatReasoning("task-chat", "task-sub", "claude-code")).toEqual({ level: "high", ultra: true })
  })

  it("does nothing for another chat, sub-chat or provider, a task without an effort, or an unreadable store", () => {
    expect(taskChatReasoning("hub-chat", "task-sub", "claude-code")).toBeUndefined()
    expect(taskChatReasoning("task-chat", "second-tab", "claude-code")).toBeUndefined()
    expect(taskChatReasoning("task-chat", "task-sub", "kimi")).toBeUndefined()
    state.task.effort = null
    expect(taskChatReasoning("task-chat", "task-sub", "claude-code")).toBeUndefined()
    state.fails = true
    expect(taskChatReasoning("task-chat", "task-sub", "claude-code")).toBeUndefined()
  })

  it("both engines fall back to it only after the turn's own selection", () => {
    // Loading the adapters starts provider runtimes; the wiring is checked in their source.
    const root = resolve(import.meta.dirname, "../../../../..")
    const claude = readFileSync(join(root, "src/main/lib/engines/claude/adapter.ts"), "utf8")
    expect(claude).toContain("taskEffortSelection(input.effort) ?? input.reasoning ?? taskChatReasoning(input.chatId, input.subChatId, CLAUDE_PROVIDER)")
    const acp = readFileSync(join(root, "src/main/lib/engines/acp/adapter.ts"), "utf8")
    expect(acp).toContain("const reasoning = input.reasoning ?? taskChatReasoning(input.chatId, input.subChatId, input.engine)")
    expect(acp).toContain("applyAcpThoughtLevel(provider, input.engine, reasoning, log, engineModelId)")
    // The fan-out guide follows the same selection, and an ACP child with «Ультракод» gets it too.
    expect(acp).toContain("const fanout = reasoning?.ultra === true && parseModelVariant(engineModelId).effort !== \"ultra\"")
    expect(acp).toContain("const fanout = Boolean(selection?.ultra && managedParent && parseModelVariant(engineModelId ?? \"\").effort !== \"ultra\")")
    expect(acp).toContain("fanout ? `${MANAGED_SUBAGENT_GUIDE}\\n\\n${ULTRA_FANOUT_GUIDE}` : MANAGED_SUBAGENT_GUIDE")
    expect(acp).not.toMatch(/input\.reasoning\?\.ultra/)
  })
})
