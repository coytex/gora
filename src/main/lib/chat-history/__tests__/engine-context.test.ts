/**
 * After the owner removed or hid messages, no engine may carry them into the next turn: Claude Code starts a fresh CLI
 * session, ACP agents start a fresh session, API agents replay only the messages in the context. All three get the
 * remaining conversation and the one-line note, never the removed text.
 */
import { describe, expect, it, vi } from "vitest"

vi.mock("../../custom-acp-agents", () => ({ resolveCustomAcpAgent: () => ({ command: process.execPath, args: [], env: {}, model: "" }) }))
vi.mock("../../agent-mcp/builtin-servers", () => ({ getBuiltinMcpServersForAcp: () => [] }))
vi.mock("../../claude/env", () => ({ getClaudeShellEnvironment: () => ({}) }))

import { CONTEXT_EXCLUDED_KEY, SESSION_ANCHOR_KEYS, inContext, isContextExcluded, turnRange } from "../../../../shared/chat-context"
import { prepareClaudeSessionTurn } from "../../claude/session"
import { engineSwitchDigest } from "../../engines/acp/turn-prompt"
import { resumeSessionIdFor } from "../../engines/acp/definitions"
import { handoffTranscript } from "../../engines/handoff"
import { compatibleHistory } from "../../openai-compatible/runtime"

const SESSION = "11111111-2222-4333-8444-555555555555"
const NOTE = "[The owner removed some earlier messages from this chat.]"
const user = (id: string, text: string, metadata: Record<string, unknown> = {}) => ({ id, role: "user", parts: [{ type: "text", text }], metadata: { provider: "claude-code", ...metadata } })
const answer = (id: string, text: string, provider = "claude-code", metadata: Record<string, unknown> = {}) => ({
  id, role: "assistant", parts: [{ type: "text", text }], metadata: { provider, sessionId: provider === "claude-code" ? SESSION : "kimi-session", ...metadata },
})
const strip = (messages: any[]) => messages.map((m) => {
  const metadata = { ...m.metadata }
  for (const key of SESSION_ANCHOR_KEYS) delete metadata[key]
  return { ...m, metadata }
})

const SECRET = "the password is hunter2"

describe("shared/chat-context", () => {
  it("reads the mark, filters the context, finds the turn of a message", () => {
    const messages = [user("u1", "a"), answer("a1", "b"), user("u2", "c", { [CONTEXT_EXCLUDED_KEY]: true }), answer("a2", "d")]
    expect(isContextExcluded(messages[2])).toBe(true)
    expect(isContextExcluded(messages[0])).toBe(false)
    expect(isContextExcluded(null)).toBe(false)
    expect(inContext(messages).map((m) => m.id)).toEqual(["u1", "a1", "a2"])
    expect(turnRange(messages, 1)).toEqual({ start: 0, end: 2 })
    expect(turnRange(messages, 2)).toEqual({ start: 2, end: 4 })
    expect(turnRange([answer("x", "lead"), user("u", "q")], 0)).toEqual({ start: 0, end: 1 })
    expect(turnRange(messages, 9)).toBeNull()
  })
})

describe("Claude Code after a change", () => {
  const before = [user("u1", SECRET), answer("a1", "noted"), user("u2", "build the header"), answer("a2", "header built")]

  it("resumed the session before the owner removed anything", () => {
    const turn = prepareClaudeSessionTurn({ messages: before, prompt: "next", storedSessionId: SESSION })
    expect(turn.sessionOptions.resume).toBe(SESSION)
  })

  it("starts a fresh session from what is left, with the note and without the removed text", () => {
    const remaining = strip(before.filter((m) => m.id !== "u1" && m.id !== "a1"))
    const turn = prepareClaudeSessionTurn({ messages: inContext(remaining), prompt: "next", storedSessionId: null, note: NOTE })
    expect(turn.sessionOptions.resume).toBeUndefined()
    expect(turn.history).toContain("build the header")
    expect(turn.history).toContain(NOTE)
    expect(turn.history).not.toContain("hunter2")
  })

  it("a hidden message stays out even if the whole transcript is passed", () => {
    const hidden = strip(before.map((m) => (m.id === "u1" || m.id === "a1" ? { ...m, metadata: { ...m.metadata, [CONTEXT_EXCLUDED_KEY]: true } } : m)))
    const turn = prepareClaudeSessionTurn({ messages: hidden, prompt: "next", storedSessionId: SESSION, note: NOTE })
    expect(turn.sessionOptions.resume).toBeUndefined()
    expect(turn.history).not.toContain("hunter2")
    expect(turn.history).toContain("header built")
  })

  it("after «start over» nothing is handed over", () => {
    const turn = prepareClaudeSessionTurn({ messages: [], prompt: "next", storedSessionId: null })
    expect(turn.sessionOptions.resume).toBeUndefined()
    expect(turn.history).toBe("")
  })
})

describe("ACP agents after a change", () => {
  const before = [user("u1", SECRET, { provider: "kimi" }), answer("a1", "noted", "kimi"), user("u2", "build the footer", { provider: "kimi" }), answer("a2", "footer built", "kimi")]

  it("resumed the Kimi session before the owner removed anything", () => {
    expect(resumeSessionIdFor("kimi", before, undefined, {} as any)).toBe("kimi-session")
  })

  it("starts a fresh session (no anchor, no run record) and hands over only what is left", () => {
    const remaining = strip(before.filter((m) => m.id !== "u1" && m.id !== "a1"))
    expect(resumeSessionIdFor("kimi", remaining, undefined, {} as any, new Map())).toBeUndefined()
    const digest = engineSwitchDigest("kimi", inContext(remaining), { fresh: true, note: NOTE })
    expect(digest).toContain("build the footer")
    expect(digest).toContain(NOTE)
    expect(digest).not.toContain("hunter2")
  })

  it("a hidden message never reaches the digest, even unfiltered", () => {
    const hidden = strip(before.map((m) => (m.id === "u1" ? { ...m, metadata: { ...m.metadata, [CONTEXT_EXCLUDED_KEY]: true } } : m)))
    expect(engineSwitchDigest("kimi", hidden, { fresh: true })).not.toContain("hunter2")
    expect(handoffTranscript(hidden).inline).not.toContain("hunter2")
  })
})

describe("API agents after a change", () => {
  it("replay only the messages in the context", () => {
    const messages = [user("u1", SECRET), answer("a1", "noted"), user("u2", "second question", { [CONTEXT_EXCLUDED_KEY]: true }), answer("a2", "second answer", "claude-code", { [CONTEXT_EXCLUDED_KEY]: true }), user("u3", "third question")]
    const text = JSON.stringify(compatibleHistory(messages))
    expect(text).toContain("hunter2")
    expect(text).toContain("third question")
    expect(text).not.toContain("second question")
    expect(text).not.toContain("second answer")
  })
})
