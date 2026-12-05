import { afterEach, describe, expect, it, vi } from "vitest"
import { childQuestionScope, createChildCanUseTool, respondToolApproval, setQuestionHooks, type QuestionHooks } from "../approvals"
import { postToChild } from "../../../subagents/child-mailbox"

const questions = [{ question: "Which flag?", header: "Flag", options: [{ label: "--fast", description: "" }], multiSelect: false }]
const forever = () => ({ mode: "unlimited" as const, timeoutMs: null, onTimeout: "stop" as const })

afterEach(() => setQuestionHooks(null))

describe("a subagent child's canUseTool", () => {
  it("allows every ordinary tool", async () => {
    const canUse = createChildCanUseTool({ runId: "child-a", emit: vi.fn() })
    expect(await canUse("Bash", { command: "ls" })).toEqual({ behavior: "allow", updatedInput: { command: "ls" } })
  })

  it("routes its AskUserQuestion to the broker under the child's own scope, never auto-allowing it", async () => {
    const opened = vi.fn(() => true)
    const closed = vi.fn()
    setQuestionHooks({ opened, closed } as QuestionHooks)
    const emit = vi.fn()
    const canUse = createChildCanUseTool({ runId: "child-b", emit, askUserWait: forever })
    const pending = canUse("AskUserQuestion", { questions }, { toolUseID: "tu-child-b" })
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ source: "child", runId: "child-b", subChatId: childQuestionScope("child-b"), toolUseId: "tu-child-b" }))
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: "ask-user-question", toolUseId: "tu-child-b" }))
    // The answer (from the main agent through the broker) comes back to the child as the tool's input.
    expect(respondToolApproval({ toolUseId: "tu-child-b", approved: true, updatedInput: { questions, answers: { "Which flag?": "--fast" } } })).toBe(true)
    expect(await pending).toEqual({ behavior: "allow", updatedInput: { questions, answers: { "Which flag?": "--fast" } } })
  })

  it("tells a child that nobody can answer to go on with a safe default, without a card", async () => {
    setQuestionHooks({ opened: () => false, closed: vi.fn() } as QuestionHooks)
    const emit = vi.fn()
    const result = await createChildCanUseTool({ runId: "child-c", emit })("AskUserQuestion", { questions }, { toolUseID: "tu-c" })
    expect(result).toMatchObject({ behavior: "deny", message: expect.stringContaining("safest reversible default") })
    expect(emit).not.toHaveBeenCalled()
  })

  it("holds a tool call back once to deliver a message the main agent sent", async () => {
    const canUse = createChildCanUseTool({ runId: "child-d", emit: vi.fn() })
    postToChild("child-d", "stop touching the lockfile")
    const held = await canUse("Edit", { file_path: "a" })
    expect(held).toMatchObject({ behavior: "deny", message: expect.stringContaining("stop touching the lockfile") })
    expect(await canUse("Edit", { file_path: "a" })).toMatchObject({ behavior: "allow" })
  })
})
