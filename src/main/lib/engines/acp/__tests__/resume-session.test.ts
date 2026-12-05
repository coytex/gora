/**
 * Which agent session a turn continues after the chat moved between engines
 * (owner's chat, Nov 8: Claude all morning, then Kimi; the first Kimi turn was
 * interrupted before it saved an answer, and the next one resumed a Kimi
 * session from the day before that knew nothing of the day's work).
 */
import { describe, expect, it, vi } from "vitest"

vi.mock("../../../custom-acp-agents", () => ({ resolveCustomAcpAgent: () => ({ command: process.execPath, args: [], env: {}, model: "" }) }))
vi.mock("../../../agent-mcp/builtin-servers", () => ({ getBuiltinMcpServersForAcp: () => [] }))
vi.mock("../../../claude/env", () => ({ getClaudeShellEnvironment: () => ({}) }))

import { describeAcpError, isSessionInUseError, isSessionNotFoundError, lastAnswerOfAnotherEngine, resumeSessionIdFor } from "../definitions"

const secrets = {} as any
const user = (id: string, provider: string) => ({ id, role: "user", parts: [{ type: "text", text: id }], metadata: { provider } })
const answer = (provider: string, sessionId: string) => ({ id: `a-${sessionId}`, role: "assistant", parts: [{ type: "text", text: "…" }], metadata: { provider, sessionId } })

describe("resumeSessionIdFor", () => {
  const yesterday = [user("k1", "kimi"), answer("kimi", "kimi-yesterday")]
  const morning = [user("c1", "claude-code"), answer("claude-code", "claude-morning")]

  it("continues the engine's newest session while no other engine answered", () => {
    const messages = [...yesterday, user("k2", "kimi"), answer("kimi", "kimi-later"), user("k3", "kimi")]
    expect(resumeSessionIdFor("kimi", messages, undefined, secrets)).toBe("kimi-later")
  })

  it("never jumps back over another engine's answer: a new session", () => {
    const messages = [...yesterday, ...morning, user("k2", "kimi")]
    expect(resumeSessionIdFor("kimi", messages, undefined, secrets)).toBeUndefined()
    // Not even when the client asks for an id (it names the session of the answer it saw last).
    expect(resumeSessionIdFor("kimi", messages, "kimi-yesterday", secrets)).toBeUndefined()
    expect(resumeSessionIdFor("kimi", messages, "claude-morning", secrets)).toBeUndefined()
  })

  it("after the switch, an interrupted turn that saved no answer is found by its run's session", () => {
    // k2 was superseded before it answered; its run recorded the session it had opened.
    const messages = [...yesterday, ...morning, user("k2", "kimi"), user("k3", "kimi")]
    const runSessions = new Map([["k1", "kimi-yesterday"], ["k2", "kimi-today"]])
    expect(resumeSessionIdFor("kimi", messages, "kimi-today", secrets, runSessions)).toBe("kimi-today")
    expect(resumeSessionIdFor("kimi", messages, undefined, secrets, runSessions)).toBe("kimi-today")
  })

  it("a message the other engine never answered does not cut the session", () => {
    // Claude hit its limit: the user's message is there, no answer.
    const messages = [...yesterday, user("c1", "claude-code"), user("k2", "kimi")]
    expect(resumeSessionIdFor("kimi", messages, undefined, secrets)).toBe("kimi-yesterday")
  })

  it("applies the same cut to Codex", () => {
    const codex = [user("x1", "codex"), answer("codex", "codex-old")]
    expect(resumeSessionIdFor("codex", [...codex, user("x2", "codex")], undefined, secrets)).toBe("codex-old")
    expect(resumeSessionIdFor("codex", [...codex, ...morning, user("x2", "codex")], "codex-old", secrets)).toBeUndefined()
  })

  it("finds the newest answer of another engine", () => {
    expect(lastAnswerOfAnotherEngine("kimi", [...yesterday, ...morning, user("k2", "kimi")])).toBe(3)
    expect(lastAnswerOfAnotherEngine("kimi", yesterday)).toBe(-1)
    // Legacy messages without a provider are nobody's.
    expect(lastAnswerOfAnotherEngine("kimi", [{ role: "assistant", metadata: { sessionId: "x" } }])).toBe(-1)
  })
})

describe("agent errors", () => {
  it("recognises a session still held by another agent process", () => {
    const refused = Object.assign(new Error("Internal error"), { code: -32603, data: { details: "This session is in use by another Kimi Code CLI instance. Stop the session in that instance or exit it, then try again." } })
    expect(isSessionInUseError(refused)).toBe(true)
    expect(isSessionInUseError("Internal error\n[agent stderr]\nwrite guard declined")).toBe(true)
    expect(isSessionInUseError(new Error("Session not found"))).toBe(false)
  })

  it("never describes an error as {}", () => {
    expect(describeAcpError(new Error(""))).toBe("Unknown engine error")
    expect(describeAcpError(new Error("boom"))).toBe("boom")
  })

  it("keeps the agent's own words of a JSON-RPC error next to its generic message", () => {
    const rpc = Object.assign(new Error("Invalid params"), { code: -32602, data: { details: "Session session_1 not found" } })
    expect(describeAcpError(rpc)).toBe("Invalid params: Session session_1 not found")
    // Not repeated when the message already says it.
    expect(describeAcpError(Object.assign(new Error("Session x not found"), { data: { details: "Session x not found" } }))).toBe("Session x not found")
  })
})

describe("isSessionNotFoundError", () => {
  it("recognises the text, the error and the JSON-RPC details of a session the agent no longer has", () => {
    expect(isSessionNotFoundError("Session session_1 not found")).toBe(true)
    expect(isSessionNotFoundError("no such session")).toBe(true)
    expect(isSessionNotFoundError(Object.assign(new Error("Invalid params"), { data: { details: "Session not found" } }))).toBe(true)
    expect(isSessionNotFoundError(Object.assign(new Error("Internal error"), { data: { message: "session abc not found" } }))).toBe(true)
  })
  it("is not fooled by other failures", () => {
    expect(isSessionNotFoundError(undefined)).toBe(false)
    expect(isSessionNotFoundError("")).toBe(false)
    expect(isSessionNotFoundError(new Error("Invalid params"))).toBe(false)
    expect(isSessionNotFoundError("File not found: a.txt")).toBe(false)
    expect(isSessionNotFoundError("This session is in use by another Kimi Code CLI instance")).toBe(false)
  })
})
