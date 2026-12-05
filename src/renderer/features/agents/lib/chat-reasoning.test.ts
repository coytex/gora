import { beforeEach, describe, expect, it, vi } from "vitest"

const storage = new Map<string, string>()
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
  clear: () => storage.clear(),
  key: (i: number) => [...storage.keys()][i] ?? null,
  get length() { return storage.size },
})

const { normalizeReasoning, resolveChatReasoning, readChatReasoning, setTaskChatReasoning, turnReasoning } = await import("./chat-reasoning")

beforeEach(() => storage.clear())

describe("chat reasoning selection", () => {
  it("a chat keeps its own selection per provider; otherwise the device default; otherwise the provider's default", () => {
    const stored = { "sub1|claude-code": { level: "max" as const, ultra: false }, "sub1|kimi": { level: "low" as const, ultra: true } }
    const defaults = { "claude-code": { level: "high" as const, ultra: false } }
    expect(resolveChatReasoning(stored, defaults, "sub1", "claude-code")).toEqual({ level: "max", ultra: false })
    expect(resolveChatReasoning(stored, defaults, "sub1", "kimi")).toEqual({ level: "low", ultra: true })
    expect(resolveChatReasoning(stored, defaults, "sub2", "claude-code")).toEqual({ level: "high", ultra: false })
    expect(resolveChatReasoning(stored, defaults, "sub2", "codex")).toEqual({ level: null, ultra: false })
  })

  it("reads an explicit old «Глубоко» once as «Высокий» for Claude only", () => {
    storage.set("preferences:extended-thinking-enabled", "true")
    expect(resolveChatReasoning({}, {}, "sub", "claude-code")).toEqual({ level: "high", ultra: false })
    expect(resolveChatReasoning({}, {}, "sub", "kimi")).toEqual({ level: null, ultra: false })
    storage.set("preferences:extended-thinking-enabled", "false")
    expect(resolveChatReasoning({}, {}, "sub", "claude-code")).toEqual({ level: null, ultra: false })
  })

  it("a project task's chat starts from the task's effort, before the device default; its own selection still wins", () => {
    const defaults = { "claude-code": { level: "medium" as const, ultra: false } }
    const task = { "task-sub|claude-code": { level: "high" as const, ultra: true } }
    expect(resolveChatReasoning({}, defaults, "task-sub", "claude-code", task)).toEqual({ level: "high", ultra: true })
    expect(resolveChatReasoning({}, defaults, "other-sub", "claude-code", task)).toEqual({ level: "medium", ultra: false })
    expect(resolveChatReasoning({}, defaults, "task-sub", "kimi", task)).toEqual({ level: null, ultra: false })
    const own = { "task-sub|claude-code": { level: "low" as const, ultra: false } }
    expect(resolveChatReasoning(own, defaults, "task-sub", "claude-code", task)).toEqual({ level: "low", ultra: false })
  })

  it("the composer of a task chat shows the task's level and a typed turn sends it (was: «По умолчанию», the model default)", () => {
    expect(turnReasoning("task-sub-1", "claude-code")).toBeUndefined()
    setTaskChatReasoning("task-sub-2", "claude-code", { level: "xhigh", ultra: false })
    expect(readChatReasoning("task-sub-2", "claude-code")).toEqual({ level: "xhigh", ultra: false })
    expect(turnReasoning("task-sub-2", "claude-code")).toEqual({ level: "xhigh", ultra: false })
    // The sent level is pinned to the chat: clearing the task's effort later does not change a running conversation.
    setTaskChatReasoning("task-sub-2", "claude-code", null)
    expect(readChatReasoning("task-sub-2", "claude-code")).toEqual({ level: "xhigh", ultra: false })
    // A chat nothing was sent from follows the task until it is cleared.
    setTaskChatReasoning("task-sub-3", "kimi", { level: "low", ultra: true })
    expect(readChatReasoning("task-sub-3", "kimi")).toEqual({ level: "low", ultra: true })
    setTaskChatReasoning("task-sub-3", "kimi", null)
    expect(readChatReasoning("task-sub-3", "kimi")).toEqual({ level: null, ultra: false })
  })

  it("ignores stored values that are not a selection", () => {
    expect(normalizeReasoning({ level: "ultra-max", ultra: "yes" })).toEqual({ level: null, ultra: false })
    expect(normalizeReasoning(null)).toBeNull()
    expect(resolveChatReasoning({ "s|claude-code": "junk" as never }, {}, "s", "claude-code")).toEqual({ level: null, ultra: false })
  })
})
