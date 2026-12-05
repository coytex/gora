import { describe, expect, it } from "vitest"
import { ACP_ENGINE_GUIDE, acpEngineGuide, engineSwitchDigest, planAcpContextTurn } from "../turn-prompt"

const msg = (role: string, text: string, provider?: string) => ({ role, parts: [{ type: "text", text }], ...(provider ? { metadata: { provider } } : {}) })

describe("the engine guide", () => {
  it("tells the agent not to end a turn promising a later result from a background job", () => {
    expect(ACP_ENGINE_GUIDE).toContain("Do not end a turn promising a later result from a background job")
    expect(ACP_ENGINE_GUIDE).toContain("wait for the job inside the turn")
    // Only the first question of an AskUserQuestion call reaches the owner on an ACP engine.
    expect(ACP_ENGINE_GUIDE).toContain("Ask one question per AskUserQuestion call")
  })
})

describe("engineSwitchDigest and secrets", () => {
  it("does not hand a key the owner pasted to the engine the chat switched to", () => {
    const key = `sk-or-v1-${"a1b2c3d4".repeat(5)}`
    const digest = engineSwitchDigest("kimi", [msg("user", `use this key ${key} for the demo`), msg("assistant", "noted", "claude-code")])
    expect(digest).toContain("use this key [OpenRouter key] for the demo")
    expect(digest).not.toContain(key)
  })
})

describe("planAcpContextTurn", () => {
  const context = "# Task ledger\nactive: T1"
  it("a new session carries the context in its system messages: no block, the hash is recorded", () => {
    const plan = planAcpContextTurn({ context, sessionId: "s1", fresh: true, prior: null })
    expect(plan.block).toBeNull()
    expect(plan.next).toMatchObject({ sessionId: "s1" })
  })
  it("a session that was told this context gets only the language reminder", () => {
    const told = planAcpContextTurn({ context, sessionId: "s1", fresh: true, prior: null }).next
    const plan = planAcpContextTurn({ context, sessionId: "s1", fresh: false, prior: told })
    expect(plan.block).toBe("(Reply in the language of the owner's messages.)")
  })
  it("a changed context, another session or an unknown record sends the whole context", () => {
    const told = planAcpContextTurn({ context, sessionId: "s1", fresh: true, prior: null }).next
    for (const input of [
      { context: `${context}, T2`, sessionId: "s1", prior: told },
      { context, sessionId: "s2", prior: told },
      { context, sessionId: "s1", prior: null },
    ]) {
      const plan = planAcpContextTurn({ ...input, fresh: false })
      expect(plan.block).toContain("refreshes your instructions")
      expect(plan.block).toContain(input.context)
      expect(plan.block).toContain("Reply in the language of the owner's messages.")
    }
  })
  it("a session whose freshness is unknown is told", () => {
    expect(planAcpContextTurn({ context, sessionId: "s1", fresh: undefined, prior: null }).block).toContain(context)
  })
})

describe("engineSwitchDigest", () => {
  it("nothing for the engine that answered last, or a chat with no history", () => {
    expect(engineSwitchDigest("kimi", [msg("user", "a", "kimi"), msg("assistant", "b", "kimi")])).toBeNull()
    expect(engineSwitchDigest("kimi", [])).toBeNull()
  })
  const switched = [
    msg("user", "one", "kimi"), msg("assistant", "kimi said one", "kimi"),
    msg("user", "two", "claude-code"), msg("assistant", `claude did ${"x".repeat(2_000)} END`, "claude-code"),
  ]
  it("a resumed session: everything said since this engine's last answer, in full", () => {
    const digest = engineSwitchDigest("kimi", switched, { fresh: false })!
    expect(digest).toContain("since your last answer")
    expect(digest).toContain("Owner: two")
    expect(digest).toContain(`Agent (claude-code): claude did ${"x".repeat(2_000)} END`)
    expect(digest).not.toContain("kimi said one")
    expect(engineSwitchDigest("kimi", switched)).toBe(digest)
  })
  it("an engine that never answered here gets the whole conversation", () => {
    const digest = engineSwitchDigest("kimi", [msg("user", "hello", "claude-code"), msg("assistant", "hi", "claude-code")])!
    expect(digest).toContain("did not see")
    expect(digest).toContain("Owner: hello")
    expect(digest).toContain("Agent (claude-code): hi")
  })
  it("a new session gets the whole conversation, its own earlier answers included", () => {
    const digest = engineSwitchDigest("kimi", switched, { fresh: true })!
    expect(digest).toContain("did not see")
    expect(digest).toContain("Owner: one")
    expect(digest).toContain("Agent (kimi): kimi said one")
    expect(digest).toContain("Owner: two")
    // The session of the engine that answered last was lost: it is told what it said itself.
    const lost = engineSwitchDigest("kimi", [msg("user", "a", "kimi"), msg("assistant", "b", "kimi")], { fresh: true })!
    expect(lost).toContain("Owner: a")
    expect(lost).toContain("Agent (kimi): b")
    expect(engineSwitchDigest("kimi", [], { fresh: true })).toBeNull()
  })
  it("a chat longer than the inline budget points the agent at the full transcript", () => {
    const long = Array.from({ length: 60 }, (_, index) => msg(index % 2 ? "assistant" : "user", `m${index} ${"y".repeat(3_000)}`, "claude-code"))
    const spilled: string[] = []
    const digest = engineSwitchDigest("kimi", long, { fresh: true, spill: (text) => { spilled.push(text); return "/sessions/sub/pasted/chat-history-abc.md" } })!
    expect(digest.length).toBeLessThan(62_000)
    expect(digest).toContain("the whole conversation is in /sessions/sub/pasted/chat-history-abc.md")
    expect(digest).toContain("m59 ")
    expect(digest).not.toContain("m0 ")
    expect(spilled).toHaveLength(1)
    expect(spilled[0]).toContain("m0 ")
  })
})

describe("acpEngineGuide", () => {
  it("is the engine rules alone, or with the Preview section after them", () => {
    expect(acpEngineGuide()).toBe(ACP_ENGINE_GUIDE)
    expect(acpEngineGuide("")).toBe(ACP_ENGINE_GUIDE)
    const withPreview = acpEngineGuide("# Preview panel\nuse preview_open")
    expect(withPreview.startsWith(ACP_ENGINE_GUIDE)).toBe(true)
    expect(withPreview).toContain("use preview_open")
  })
  it("a changed guide changes what a running session is told (the context hash refreshes it)", () => {
    const before = planAcpContextTurn({ context: acpEngineGuide(), sessionId: "s", fresh: false, prior: null })
    const after = planAcpContextTurn({ context: acpEngineGuide("# Preview panel"), sessionId: "s", fresh: false, prior: before.next })
    expect(after.next.hash).not.toBe(before.next.hash)
    expect(after.block).toContain("# Preview panel")
  })
})

describe("the server runtime section of the engine guide", () => {
  it("is part of the guide only when the Docker feature is on, after the preview section", () => {
    expect(acpEngineGuide("PREVIEW", "")).toBe(`${ACP_ENGINE_GUIDE}\n\nPREVIEW`)
    expect(acpEngineGuide(undefined, "")).toBe(ACP_ENGINE_GUIDE)
    expect(acpEngineGuide("PREVIEW", "# Server runtime\nx")).toBe(`${ACP_ENGINE_GUIDE}\n\nPREVIEW\n\n# Server runtime\nx`)
  })
  it("reads the process configuration by default (off here: no DOCKER_HOST)", () => {
    const before = process.env.DOCKER_HOST
    delete process.env.DOCKER_HOST
    try {
      expect(acpEngineGuide()).toBe(ACP_ENGINE_GUIDE)
      process.env.DOCKER_HOST = "tcp://127.0.0.1:2375"
      expect(acpEngineGuide()).toContain("# Server runtime")
    } finally {
      if (before === undefined) delete process.env.DOCKER_HOST
      else process.env.DOCKER_HOST = before
    }
  })
})
