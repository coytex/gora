/** The pieces of the real bridge that need no running Gora: how a turn is addressed and how run chunks read. */
import { describe, expect, it } from "vitest"
import { buildStartBody, chunkToEvents } from "../bridge"
import type { ResolvedTarget } from "../port"

const target = (extra: Partial<ResolvedTarget> = {}): ResolvedTarget => ({
  kind: "project", targetId: "p1", label: "Catalog", chatId: "c1", subChatId: "s1", cwd: "/work/p1", projectPath: "/work/p1", provider: "claude-code", model: null, mode: "agent", projectId: "p1", ...extra,
})

describe("buildStartBody", () => {
  it("is a turn of the owner's chat: no agent: prefix, so a busy project chat holds it like a typed message", () => {
    const body = buildStartBody(target(), { prompt: "hi", clientMessageId: "tg:5:10" })
    expect(body).toEqual({ provider: "claude-code", clientMessageId: "tg:5:10", input: { chatId: "c1", subChatId: "s1", prompt: "hi", cwd: "/work/p1", projectPath: "/work/p1", mode: "agent" } })
    expect(body.clientMessageId.startsWith("agent:")).toBe(false)
  })

  it("the hub runs on the owner's model settings", () => {
    expect(buildStartBody(target({ kind: "hub", provider: "auto" }), { prompt: "p", clientMessageId: "m" })).toMatchObject({ provider: "auto", input: { purpose: "hub", subChatId: "s1" } })
  })

  it("other engines get a run id and the sub-chat's model", () => {
    const body = buildStartBody(target({ provider: "codex", model: "gpt-5" }), { prompt: "p", clientMessageId: "m" }) as unknown as { input: Record<string, string> }
    expect(body.input.model).toBe("gpt-5")
    expect(body.input.runId).toMatch(/^[0-9a-f-]{36}$/)
  })
})

describe("chunkToEvents", () => {
  it("maps text, breaks and each tool call once", () => {
    const seen = new Set<string>()
    expect(chunkToEvents({ type: "text-start", id: "1" }, seen)).toEqual([{ type: "text-break" }])
    expect(chunkToEvents({ type: "text-delta", id: "1", delta: "Привет" }, seen)).toEqual([{ type: "text", delta: "Привет" }])
    expect(chunkToEvents({ type: "text-delta", id: "1", delta: "" }, seen)).toEqual([])
    expect(chunkToEvents({ type: "tool-input-start", toolCallId: "t1", toolName: "Bash" }, seen)).toEqual([{ type: "tool", name: "Bash" }])
    expect(chunkToEvents({ type: "tool-input-available", toolCallId: "t1", toolName: "Bash" }, seen)).toEqual([])
    expect(chunkToEvents({ type: "error", errorText: "boom" }, seen)).toEqual([{ type: "error", text: "boom" }])
    expect(chunkToEvents({ type: "finish" }, seen)).toEqual([])
  })
})
