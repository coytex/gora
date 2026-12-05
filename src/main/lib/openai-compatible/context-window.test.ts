import { beforeEach, describe, expect, it } from "vitest"
import { compatibleError, compatibleHistory, contextOverflow, estimateTokens, HISTORY_TOKEN_CAP, REMOTE_HISTORY_TOKEN_CAP, historyTokenBudget, windowCompatibleHistory } from "./runtime"
import { isLocalBaseUrl, probeOpenAICompatibleContextSize, resetContextSizeCacheForTests } from "./context-size"

const text = (role: "user" | "assistant", body: string) => ({ role, parts: [{ type: "text", text: body }] })
const long = (n: number) => Array.from({ length: n }, (_, i) => (i % 2 === 0 ? text("user", `вопрос ${i} ${"я".repeat(900)}`) : text("assistant", `ответ ${i} ${"ы".repeat(900)}`)))

describe("context window of an openai-compatible turn", () => {
  it("keeps the newest messages within the budget, starts on a user message and says how many were left out", () => {
    const history = compatibleHistory([...long(600), text("user", "последний вопрос")])
    const { messages, omitted } = windowCompatibleHistory(history, 6_000)
    expect(omitted).toBeGreaterThan(500)
    expect(messages[0]!.role).toBe("user")
    expect(messages[1]!.role).toBe("assistant")
    expect(String(messages[1]!.content)).toContain(`${omitted} более ранних`)
    expect(messages[2]!.role).toBe("user")
    expect(messages.at(-1)).toEqual({ role: "user", content: "последний вопрос" })
    expect(messages.reduce((n, m) => n + estimateTokens(String(m.content)), 0)).toBeLessThanOrEqual(6_200)
  })

  it("keeps the first user message (the brief) in a 600-message history, shortened when it is long", () => {
    const brief = `ЗАДАЧА: собрать сайт. ${"правило ".repeat(40)}`
    const chat = [text("user", brief), ...long(600).slice(1), text("user", "последний вопрос")]
    const { messages } = windowCompatibleHistory(compatibleHistory(chat), 6_000)
    expect(String(messages[0]!.content)).toContain("ЗАДАЧА: собрать сайт.")
    expect(messages.at(-1)).toEqual({ role: "user", content: "последний вопрос" })
    const big = `НАЧАЛО БРИФА ${"щ".repeat(60_000)} КОНЕЦ БРИФА`
    const cut = windowCompatibleHistory(compatibleHistory([text("user", big), ...long(600).slice(1), text("user", "ещё")]), 6_000).messages
    expect(String(cut[0]!.content)).toContain("НАЧАЛО БРИФА")
    expect(String(cut[0]!.content)).toContain("КОНЕЦ БРИФА")
    expect(estimateTokens(String(cut[0]!.content))).toBeLessThanOrEqual(1_300)
    expect(cut.reduce((n, m) => n + estimateTokens(String(m.content)), 0)).toBeLessThanOrEqual(6_300)
  })

  it("leaves a short history alone", () => {
    const history = compatibleHistory([text("user", "a"), text("assistant", "b"), text("user", "c")])
    expect(windowCompatibleHistory(history, 6_000)).toEqual({ messages: history, omitted: 0 })
  })

  it("always keeps the latest user message and cuts it in the middle only when it alone exceeds the budget", () => {
    const giant = `НАЧАЛО ${"щ".repeat(90_000)} КОНЕЦ`
    const { messages } = windowCompatibleHistory(compatibleHistory([text("user", "старое"), text("assistant", "ответ"), text("user", giant)]), 3_000)
    const last = String(messages.at(-1)!.content)
    expect(last).toContain("НАЧАЛО")
    expect(last.endsWith("КОНЕЦ")).toBe(true)
    expect(last).toContain("сокращено")
    expect(estimateTokens(last)).toBeLessThan(3_100)
  })

  it("keeps what came after the latest user message (a tool answer of the running turn) and caps old tool outputs harder", () => {
    const tool = (n: number, body: string) => ({ role: "assistant", parts: [{ type: "tool-read", toolCallId: `t${n}`, output: { body } }] })
    const messages = [text("user", "ранний"), tool(1, "x".repeat(20_000)), text("user", "p"), text("assistant", "q"), text("user", "r"), text("assistant", "s"), text("user", "последний"), tool(2, "y".repeat(20_000))]
    const history = compatibleHistory(messages, { toolChars: 5_000, oldToolChars: 1_000 })
    expect(String(history[1]!.content).length).toBeLessThan(1_300)
    expect(String(history.at(-1)!.content).length).toBeGreaterThan(4_500)
    expect(String(history.at(-1)!.content).length).toBeLessThan(5_300)
    expect(compatibleHistory(messages).filter((m) => String(m.content).length > 15_000)).toHaveLength(2)
    const windowed = windowCompatibleHistory(history, 2_500)
    expect(windowed.messages.map((m) => m.role).slice(-2)).toEqual(["user", "assistant"])
  })

  it("derives the budget from the server's context size, with the cap and a floor; unknown means the cap", () => {
    expect(historyTokenBudget(null)).toBe(HISTORY_TOKEN_CAP)
    expect(historyTokenBudget(65_536, 0)).toBe(HISTORY_TOKEN_CAP)
    expect(historyTokenBudget(16_384, 4_000)).toBe(Math.floor(16_384 * 0.9) - 4_000 - 4_096)
    expect(historyTokenBudget(4_096, 3_000)).toBe(2_000)
  })

  it("uses a larger cap for an unknown remote server, the slow cap for a local one, and honours a large n_ctx and the env override", () => {
    expect(historyTokenBudget(null, 0, { local: false })).toBe(REMOTE_HISTORY_TOKEN_CAP)
    expect(REMOTE_HISTORY_TOKEN_CAP).toBeGreaterThanOrEqual(64_000)
    expect(historyTokenBudget(null, 0, { local: true })).toBe(HISTORY_TOKEN_CAP)
    expect(historyTokenBudget(131_072, 2_000, { local: false })).toBe(REMOTE_HISTORY_TOKEN_CAP)
    expect(historyTokenBudget(32_768, 2_000, { local: false })).toBe(Math.floor(32_768 * 0.9) - 2_000 - 4_096)
    process.env.GORA_HISTORY_TOKEN_CAP = "40000"
    try { expect(historyTokenBudget(null, 0, { local: true })).toBe(40_000) } finally { delete process.env.GORA_HISTORY_TOKEN_CAP }
  })

  it("recognises local servers by address", () => {
    for (const url of ["http://lfm25-8b:8080/v1", "http://127.0.0.1:8080/v1", "http://localhost:1234/v1", "http://192.168.1.5/v1", "http://172.21.0.1:20010/v1", "http://[::1]:8080/v1"]) expect(isLocalBaseUrl(url)).toBe(true)
    for (const url of ["https://api.openai.com/v1", "https://openrouter.ai/api/v1", "http://8.8.8.8/v1", "not a url"]) expect(isLocalBaseUrl(url)).toBe(false)
  })

  describe("llama.cpp context size", () => {
    beforeEach(() => resetContextSizeCacheForTests())
    it("reads n_ctx from /props once, and tolerates servers without it", async () => {
      let calls = 0
      const ok = (async () => { calls++; return new Response(JSON.stringify({ default_generation_settings: { n_ctx: 65536 } })) }) as typeof fetch
      expect(await probeOpenAICompatibleContextSize({ baseUrl: "http://m1:8080/v1", apiKey: "" }, ok)).toBe(65536)
      expect(await probeOpenAICompatibleContextSize({ baseUrl: "http://m1:8080/v1", apiKey: "" }, ok)).toBe(65536)
      expect(calls).toBe(1)
      expect(await probeOpenAICompatibleContextSize({ baseUrl: "http://m2:8080/v1", apiKey: "" }, (async () => new Response("no", { status: 404 })) as typeof fetch)).toBeNull()
      expect(await probeOpenAICompatibleContextSize({ baseUrl: "http://m3:8080/v1", apiKey: "" }, (async () => { throw new Error("down") }) as typeof fetch)).toBeNull()
    })
  })
})

describe("context overflow errors", () => {
  const llama = Object.assign(new Error("Bad Request"), { statusCode: 400, responseBody: '{"error":{"code":400,"message":"request (70123 tokens) exceeds the available context size (65536 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":70123,"n_ctx":65536}}' })
  it("says so in plain words, with the sizes when the server names them", () => {
    expect(contextOverflow(llama)).toEqual({ prompt: 70123, limit: 65536 })
    const message = compatibleError(llama)
    expect(message).toContain("длиннее контекста модели")
    expect(message).toMatch(/70\D?123/)
    expect(message).toMatch(/65\D?536/)
    expect(compatibleError(Object.assign(new Error("context_length_exceeded"), { statusCode: 400 }))).toMatch(/длиннее контекста модели/)
  })
  it("leaves other 400s and 5xx alone", () => {
    expect(contextOverflow(Object.assign(new Error("bad json"), { statusCode: 400 }))).toBeNull()
    expect(compatibleError(Object.assign(new Error("boom"), { statusCode: 502 }))).toContain("HTTP 502")
  })
})
