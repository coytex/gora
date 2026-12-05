/**
 * The Home chat's ACP agent session starts over once it has grown too large:
 * the estimate from the transcript, the threshold and the exchanges carried
 * into the fresh session.
 */
import { describe, expect, it } from "vitest"
import {
  HUB_SESSION_ROTATE_CHARS,
  latestProviderSession,
  planHubSessionRotation,
  providerSessionChars,
  recentExchangesBlock,
} from "../hub-session-rotation"

const user = (text: string, extra: unknown[] = []) => ({ id: `u-${text.slice(0, 8)}`, role: "user", parts: [{ type: "text", text }, ...extra] })
const assistant = (provider: string, sessionId: string, parts: unknown[]) => ({ id: `a-${Math.random()}`, role: "assistant", parts, metadata: { provider, sessionId } })
const text = (value: string) => ({ type: "text", text: value })
const x = (count: number) => "x".repeat(count)

describe("hub agent session size", () => {
  it("counts a session's answers, reasoning, tool calls and the requests they answered", () => {
    const messages = [
      user(x(100)),
      assistant("kimi", "s1", [
        { type: "step-start" },
        { type: "reasoning", text: x(1_000) },
        { type: "tool-mcp__gora-life__notes", state: "output-available", input: { q: "ab" }, output: x(5_000) },
        text(x(300)),
      ]),
      user(x(50), [{ type: "data-image", data: { base64Data: x(90_000), mediaType: "image/png" } }, { type: "file-content", filePath: "/a.md", content: x(700) }]),
      assistant("kimi", "s1", [text(x(40)), { type: "dynamic-tool", toolName: "Bash", input: "ls", output: { stdout: x(20) }, errorText: x(5) }]),
    ]
    const tool1 = JSON.stringify({ q: "ab" }).length + 5_000
    const tool2 = 2 + JSON.stringify({ stdout: x(20) }).length + 5
    expect(providerSessionChars(messages, "kimi", "s1")).toBe(100 + 1_000 + tool1 + 300 + 50 + 700 + 40 + tool2)
  })

  it("counts only the session the provider would resume, also when other engines answered in between", () => {
    const messages = [
      user(x(10)), assistant("kimi", "old", [text(x(1_000))]),
      user(x(20)), assistant("claude-code", "c1", [text(x(50_000))]),
      user(x(30)), assistant("kimi", "s2", [text(x(2_000))]),
      user(x(40)), assistant("claude-code", "c2", [text(x(60_000))]),
      user(x(50)), assistant("kimi", "s2", [text(x(3_000))]),
      // A request with no answer yet (the turn being planned) belongs to no session.
      user(x(60)),
    ]
    expect(latestProviderSession(messages, "kimi")).toBe("s2")
    expect(providerSessionChars(messages, "kimi", "s2")).toBe(30 + 2_000 + 50 + 3_000)
    expect(latestProviderSession(messages, "codex")).toBeNull()
  })
})

describe("hub agent session rotation", () => {
  const big = (chars: number) => [user("first"), assistant("kimi", "s1", [{ type: "tool-Read", input: {}, output: x(chars) }, text("done")])]

  it("keeps a session below the threshold", () => {
    expect(planHubSessionRotation({ history: big(HUB_SESSION_ROTATE_CHARS - 1_000), provider: "kimi" })).toBeNull()
    expect(planHubSessionRotation({ history: [], provider: "kimi" })).toBeNull()
  })

  it("starts over a session past the threshold and carries the last exchanges", () => {
    const history = [...big(HUB_SESSION_ROTATE_CHARS), user("how is the build going?"), assistant("kimi", "s1", [{ type: "reasoning", text: "private thoughts" }, text("The build is ready: app-release.apk")])]
    const rotation = planHubSessionRotation({ history, provider: "kimi" })
    expect(rotation).toMatchObject({ sessionId: "s1" })
    expect(rotation!.chars).toBeGreaterThanOrEqual(HUB_SESSION_ROTATE_CHARS)
    expect(rotation!.carryOver).toContain("## Conversation so far")
    expect(rotation!.carryOver).toContain("Owner: how is the build going?")
    expect(rotation!.carryOver).toContain("Assistant: The build is ready: app-release.apk")
    // Tool output and reasoning stay behind: they are what made the session large.
    expect(rotation!.carryOver).not.toContain("private thoughts")
    expect(rotation!.carryOver!.length).toBeLessThan(8_000)
  })

  it("does not start over for another provider's large session", () => {
    expect(planHubSessionRotation({ history: big(HUB_SESSION_ROTATE_CHARS * 2), provider: "codex" })).toBeNull()
  })

  it("is not triggered again by the fresh session", () => {
    const history = [...big(HUB_SESSION_ROTATE_CHARS * 2), user("hello"), assistant("kimi", "s2", [text("hi")])]
    expect(planHubSessionRotation({ history, provider: "kimi" })).toBeNull()
  })
})

describe("exchanges carried into a fresh session", () => {
  it("keeps the last six requests with their answers, oldest first, long ones clipped", () => {
    const messages = Array.from({ length: 9 }, (_, i) => [user(`question ${i + 1}`), assistant("kimi", "s1", [text(`answer ${i + 1}`)])]).flat()
    messages.push(user(`long ${x(2_000)}`), assistant("claude-code", "c1", [text(`reply ${x(3_000)}`)]))
    const block = recentExchangesBlock(messages)!
    expect(block).not.toContain("question 4")
    expect(block.indexOf("Owner: question 5")).toBeGreaterThan(-1)
    expect(block.indexOf("Owner: question 5")).toBeLessThan(block.indexOf("Assistant: answer 9"))
    expect(block).toMatch(/Owner: long x{595}…/)
    expect(block).toMatch(/Assistant: reply x{894}…$/)
  })

  it("has nothing to carry from a chat without visible text", () => {
    expect(recentExchangesBlock([])).toBeNull()
    expect(recentExchangesBlock([assistant("kimi", "s1", [{ type: "tool-Read", input: {}, output: "x" }])])).toBeNull()
  })
})
