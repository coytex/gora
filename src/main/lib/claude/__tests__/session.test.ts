import { describe, expect, it } from "vitest"
import { prepareClaudeSessionTurn } from "../session"
import { createTransformer } from "../transform"

const own = "a0dcd6b0-2646-4d90-93d2-fb11cb224c70"
const foreign = "session_ee30dd7a-224b-44df-af55-116a799e890e"
const user = (text: string) => ({ role: "user", parts: [{ type: "text", text }] })
const assistant = (provider: string, sessionId: string) => ({ role: "assistant", parts: [{ type: "text", text: "Previous answer" }], metadata: { provider, sessionId } })

describe("Claude request session boundary", () => {
  it("starts a fresh session with history when the Claude session file is not on this runtime", () => {
    const messages = [user("Earlier question"), assistant("claude-code", own), user("Current request")]
    const missing = prepareClaudeSessionTurn({ messages, prompt: "Current request", requestedSessionId: own, storedSessionId: own, isSessionAvailable: () => false })
    expect(missing.sessionOptions).toEqual({})
    expect(missing.history).toContain("Earlier question")
    expect(missing.history).toContain("Previous answer")
    const present = prepareClaudeSessionTurn({ messages, prompt: "Current request", requestedSessionId: own, storedSessionId: own, isSessionAvailable: (id) => id === own })
    expect(present.sessionOptions).toEqual({ resume: own })
    expect(present.history).toBe("")
  })
  it("labels streamed and persisted Claude metadata with its provider", () => {
    const chunks = [...createTransformer()({ type: "result", subtype: "success", session_id: own, usage: {}, total_cost_usd: 0 })]
    const metadata = chunks.find(chunk => chunk.type === "message-metadata")
    expect(metadata).toMatchObject({ messageMetadata: { provider: "claude-code", sessionId: own } })
    expect(chunks.find(chunk => chunk.type === "finish")).toMatchObject({ messageMetadata: { provider: "claude-code", sessionId: own } })
  })
  it("starts a fresh Claude session with history when the last answer belongs to Kimi", () => {
    const messages = [user("Earlier question"), assistant("kimi", foreign), user("Current request")]
    const before = JSON.stringify(messages)
    const result = prepareClaudeSessionTurn({ messages, prompt: "Current request", requestedSessionId: foreign, storedSessionId: foreign })
    expect(result.sessionOptions).toEqual({})
    expect(result.history).toContain("Earlier question")
    expect(result.history).toContain("Previous answer")
    expect(result.history).not.toContain("Current request")
    expect(result.history).not.toContain(foreign)
    expect(JSON.stringify(messages)).toBe(before)
  })
  it("never continues an old Claude session across a newer foreign answer", () => {
    const result = prepareClaudeSessionTurn({ messages: [assistant("claude-code", own), assistant("cursor", own)], prompt: "New request", requestedSessionId: own, storedSessionId: own })
    expect(result.sessionOptions).toEqual({})
    expect(result.history).toContain("Previous answer")
  })
  it("resumes only the owned session and preserves explicit rollback/fork options", () => {
    const message = assistant("claude-code", own)
    Object.assign(message.metadata, { shouldForkResume: true, sdkMessageUuid: "130349fb-14e7-4683-8c86-e4bdedcf6127" })
    const result = prepareClaudeSessionTurn({ messages: [message], prompt: "Next", requestedSessionId: foreign })
    expect(result.sessionOptions).toEqual({ resume: own, resumeSessionAt: "130349fb-14e7-4683-8c86-e4bdedcf6127", forkSession: true })
    expect(result.history).toBe("")
  })
  it("does not carry history or resume into an explicitly clean pipeline request", () => {
    expect(prepareClaudeSessionTurn({ messages: [assistant("claude-code", own)], prompt: "Clean task", requestedSessionId: own, forceNewSession: true })).toEqual({ sessionOptions: {}, history: "" })
  })
  it("never uses implicit continue for an empty or unproven conversation", () => {
    expect(prepareClaudeSessionTurn({ messages: [], prompt: "Hello", storedSessionId: own }).sessionOptions).toEqual({})
  })
  it("bounds handoff history and omits tools, attachments and metadata", () => {
    const result = prepareClaudeSessionTurn({ messages: [
      user("x".repeat(30000)),
      { ...assistant("kimi", foreign), parts: [{ type: "tool-secret", input: "DO_NOT_COPY" }, { type: "text", text: "Recent context" }, { type: "data-image", data: "DO_NOT_COPY" }] },
    ], prompt: "New request" })
    expect(result.history.length).toBeLessThan(16000)
    expect(result.history).toContain("Recent context")
    expect(result.history).not.toContain("DO_NOT_COPY")
  })
  it("hands a switched chat the whole conversation, and a long one as a file too", () => {
    const short = prepareClaudeSessionTurn({ messages: [user("First question"), assistant("kimi", foreign), user("Second question"), assistant("kimi", foreign), user("Now you")], prompt: "Now you" })
    expect(short.history).toContain("did not see")
    expect(short.history).toContain("Owner: First question")
    expect(short.history).toContain("Owner: Second question")
    expect(short.history).toContain("Agent (kimi): Previous answer")
    expect(short.history).not.toContain("Now you")
    const many = Array.from({ length: 60 }, (_, index) => (index % 2 ? assistant("kimi", foreign) : user(`q${index} ${"y".repeat(4000)}`)))
    const spilled: string[] = []
    const long = prepareClaudeSessionTurn({ messages: many, prompt: "Next", spill: (text) => { spilled.push(text); return "/s/pasted/chat-history-abc.md" } })
    expect(long.history.length).toBeLessThan(62000)
    expect(long.history).toContain("the whole conversation is in /s/pasted/chat-history-abc.md")
    expect(long.history).toContain("q58 ")
    expect(long.history).not.toContain("q0 ")
    expect(spilled[0]).toContain("q0 ")
  })
  it("writes no file for a resumed or an explicitly clean session", () => {
    const spill = () => { throw new Error("must not spill") }
    expect(prepareClaudeSessionTurn({ messages: [user("a"), assistant("claude-code", own)], prompt: "b", requestedSessionId: own, spill }).history).toBe("")
    expect(prepareClaudeSessionTurn({ messages: [user("a"), assistant("kimi", foreign)], prompt: "b", forceNewSession: true, spill }).history).toBe("")
  })
})
