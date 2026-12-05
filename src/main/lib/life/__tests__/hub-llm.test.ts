import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  available: true,
  token: "oauth-token" as string | null,
  events: [] as unknown[],
  exitError: null as Error | null,
  options: null as Record<string, unknown> | null,
  resolved: null as null | { provider: string; modelId: string | null; choice: { provider: string; model: string | null; effort: string } },
  compatible: vi.fn(async (_input: Record<string, unknown>): Promise<string> => "локальный ответ"),
  acp: vi.fn(async (_input: Record<string, unknown>): Promise<string> => "ответ Kimi"),
}))

vi.mock("../../models/config", () => ({
  resolvePurpose: async () => state.resolved,
  getModelCatalog: async () => ({ providers: [{ id: "openai:lfm", label: "Мой сервер" }] }),
}))
vi.mock("../../openai-compatible/oneshot", () => ({ compatibleOneShot: state.compatible }))
vi.mock("../../engines/acp/oneshot", () => ({ acpOneShot: state.acp }))

vi.mock("../../provider-availability", () => ({
  assertProviderAvailable: async () => { if (!state.available) throw new Error("unavailable") },
  getProviderRuntimeSecrets: async () => ({}),
}))
vi.mock("../../claude/env", () => ({ buildClaudeEnv: () => ({ PATH: "/bin" }), getBundledClaudeBinaryPath: () => "/bin/claude" }))
vi.mock("../../claude/credentials", () => ({ getClaudeOAuthToken: () => state.token }))
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ options }: { options: Record<string, unknown> }) => {
    state.options = options
    return {
      async *[Symbol.asyncIterator]() {
        for (const e of state.events) yield e
        if (state.exitError) throw state.exitError
      },
      close() {},
    }
  },
}))

const { oneShotLlm, buildOneShotPrompt, LlmUnavailableError, resetOneShotFailuresForTests } = await import("../hub-llm")

beforeEach(() => {
  vi.restoreAllMocks()
  state.available = true
  state.token = "oauth-token"
  state.events = []
  state.exitError = null
  state.options = null
  state.resolved = null
  state.compatible.mockReset().mockResolvedValue("локальный ответ")
  state.acp.mockReset().mockResolvedValue("ответ Kimi")
  resetOneShotFailuresForTests()
})

const choose = (provider: string, modelId: string | null = null) => {
  state.resolved = { provider, modelId, choice: { provider, model: modelId, effort: "normal" } }
}

describe("oneShotLlm", () => {
  it("answers through the hub's Claude account with no tools and no session", async () => {
    state.events = [{ type: "assistant" }, { type: "result", subtype: "success", is_error: false, result: "  QA ответ  " }]
    expect(await oneShotLlm({ system: "QA система", user: "QA вопрос" })).toBe("QA ответ")
    expect(state.options).toMatchObject({ systemPrompt: "QA система", maxTurns: 1, tools: [], persistSession: false, model: "sonnet" })
    expect((state.options!.env as Record<string, string>).CLAUDE_CODE_OAUTH_TOKEN).toBe("oauth-token")
  })

  it("never returns placeholder text: «Not logged in» is an explicit error, even when the CLI then exits 1", async () => {
    state.events = [{ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" }]
    state.exitError = new Error("Claude Code process exited with code 1")
    await expect(oneShotLlm({ system: "s", user: "u" })).rejects.toThrow(/нет доступа к модели/)
  })

  it("no provider / no account → LlmUnavailableError", async () => {
    state.available = false
    await expect(oneShotLlm({ system: "s", user: "u" })).rejects.toBeInstanceOf(LlmUnavailableError)
    state.available = true
    state.token = null
    await expect(oneShotLlm({ system: "s", user: "u" })).rejects.toThrow("нет активного аккаунта Claude")
  })

  it("folds history into the prompt", () => {
    expect(buildOneShotPrompt({ system: "", user: "QA вопрос", history: [{ role: "user", content: "QA раньше" }] }))
      .toBe("Предыдущий разговор:\nПользователь: QA раньше\n\nQA вопрос")
  })
})

describe("oneShotLlm on the provider chosen for «Аналитика и советы»", () => {
  it("a local connection: one completion with the system and the prompt, never Claude", async () => {
    choose("openai:lfm", "lfm2-8b")
    state.available = false // no Claude to take over: the whole budget goes to the connection
    expect(await oneShotLlm({ system: "QA система", user: "QA вопрос", history: [{ role: "user", content: "QA раньше" }], timeoutMs: 5000 })).toBe("локальный ответ")
    expect(state.compatible).toHaveBeenCalledWith({ providerId: "openai:lfm", model: "lfm2-8b", system: "QA система", prompt: "Предыдущий разговор:\nПользователь: QA раньше\n\nQA вопрос", timeoutMs: 5000 })
    expect(state.options).toBeNull()
  })

  it("Kimi and Codex go to the ACP one-shot with their engine and model; with Claude as backup they get 2/3 of the budget", async () => {
    choose("kimi")
    expect(await oneShotLlm({ system: "s", user: "u" })).toBe("ответ Kimi")
    expect(state.acp).toHaveBeenLastCalledWith({ engine: "kimi", model: null, system: "s", prompt: "u", timeoutMs: 60_000 })
    choose("codex", "gpt-6-luna[medium]")
    await oneShotLlm({ system: "s", user: "u", timeoutMs: 120_000 })
    expect(state.acp).toHaveBeenLastCalledWith({ engine: "codex", model: "gpt-6-luna[medium]", system: "s", prompt: "u", timeoutMs: 80_000 })
    state.available = false
    await oneShotLlm({ system: "s", user: "u", timeoutMs: 120_000 })
    expect(state.acp).toHaveBeenLastCalledWith(expect.objectContaining({ engine: "codex", timeoutMs: 120_000 }))
  })

  it("a caller that names a Claude model keeps Claude, whatever the setting", async () => {
    choose("kimi")
    state.events = [{ type: "result", subtype: "success", is_error: false, result: "Claude ответ" }]
    expect(await oneShotLlm({ system: "s", user: "u", model: "haiku" })).toBe("Claude ответ")
    expect(state.acp).not.toHaveBeenCalled()
    expect(state.options).toMatchObject({ model: "haiku" })
  })

  it("nothing set, or Claude chosen: the Claude path with the chosen model", async () => {
    state.events = [{ type: "result", subtype: "success", is_error: false, result: "ок" }]
    await oneShotLlm({ system: "s", user: "u" })
    expect(state.options).toMatchObject({ model: "sonnet" })
    state.resolved = { provider: "claude-code", modelId: "opus", choice: { provider: "claude-code", model: "opus", effort: "deep" } }
    Object.assign(state.resolved, { maxThinkingTokens: 32_000 })
    await oneShotLlm({ system: "s", user: "u" })
    expect(state.options).toMatchObject({ model: "opus", maxThinkingTokens: 32_000 })
    expect(state.compatible).not.toHaveBeenCalled()
  })

  it("a Settings level on the one-shot's model: «Выкл» turns thinking off, «Ультракод» is just a level here", async () => {
    state.events = [{ type: "result", subtype: "success", is_error: false, result: "ок" }]
    state.resolved = { provider: "claude-code", modelId: "claude-haiku-4-5", choice: { provider: "claude-code", model: "claude-haiku-4-5", effort: "normal" } }
    Object.assign(state.resolved, { reasoning: { level: "off", ultra: false } })
    await oneShotLlm({ system: "s", user: "u" })
    expect(state.options).toMatchObject({ model: "claude-haiku-4-5", thinking: { type: "disabled" } })
    expect(state.options).not.toHaveProperty("maxThinkingTokens")
    state.resolved = { provider: "claude-code", modelId: "claude-opus-4-6", choice: { provider: "claude-code", model: "claude-opus-4-6", effort: "normal" } }
    Object.assign(state.resolved, { reasoning: { level: null, ultra: true } })
    await oneShotLlm({ system: "s", user: "u" })
    expect(state.options).toMatchObject({ model: "claude-opus-4-6", effort: "max" })
  })

  it("the chosen provider fails: Claude answers and the reason is logged", async () => {
    choose("openai:lfm")
    state.compatible.mockRejectedValue(new Error("модель не ответила вовремя"))
    state.events = [{ type: "result", subtype: "success", is_error: false, result: "запасной ответ" }]
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    expect(await oneShotLlm({ system: "s", user: "u" })).toBe("запасной ответ")
    expect(log.mock.calls.some(([line]) => String(line).includes("oneshot: openai:lfm failed (модель не ответила вовремя) — trying Claude"))).toBe(true)
    expect(state.options).toMatchObject({ model: "sonnet" })
    log.mockRestore()
  })

  it("both fail: one Russian LlmUnavailableError naming both, never a made-up answer", async () => {
    choose("kimi")
    state.acp.mockRejectedValue(new Error("не подключён"))
    state.available = false
    vi.spyOn(console, "log").mockImplementation(() => {})
    const error = await oneShotLlm({ system: "s", user: "u" }).catch((e) => e)
    expect(error).toBeInstanceOf(LlmUnavailableError)
    expect(error.message).toBe("Kimi: не подключён; Claude не подключён на этом сервере")
    choose("openai:lfm")
    state.compatible.mockRejectedValue(new Error("401 unauthorized"))
    const local = await oneShotLlm({ system: "s", user: "u" }).catch((e) => e)
    expect(local.message).toMatch(/^Мой сервер: нет доступа к модели \(проверьте подключение Мой сервер в настройках\)/)
  })

  it("an answer the caller can't use (validate throws) is asked again on Claude, without a cooldown", async () => {
    choose("kimi")
    state.acp.mockResolvedValue("просто текст")
    state.events = [{ type: "result", subtype: "success", is_error: false, result: "{\"ok\":1}" }]
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    const validate = (text: string) => { if (!text.startsWith("{")) throw new Error("модель ответила не в том формате") }
    expect(await oneShotLlm({ system: "s", user: "u", validate })).toBe("{\"ok\":1}")
    expect(log.mock.calls.some(([line]) => String(line).includes("kimi failed (ответ не подошёл: модель ответила не в том формате) — trying Claude"))).toBe(true)
    // Kimi works, its answer just did not fit: the next call asks Kimi again.
    state.acp.mockResolvedValue("{\"kimi\":1}")
    expect(await oneShotLlm({ system: "s", user: "u", validate })).toBe("{\"kimi\":1}")
    expect(state.acp).toHaveBeenCalledTimes(2)
    // No Claude: the reason is explicit, never the unusable text.
    state.acp.mockResolvedValue("просто текст")
    state.available = false
    await expect(oneShotLlm({ system: "s", user: "u", validate })).rejects.toThrow("Kimi: ответ не подошёл: модель ответила не в том формате; Claude не подключён на этом сервере")
  })

  it("the fallback gets only what is left of the budget", async () => {
    choose("kimi")
    let now = 1_000_000
    vi.spyOn(Date, "now").mockImplementation(() => now)
    state.acp.mockImplementation(async () => { now += 60_000; throw new Error("timeout") })
    state.events = [{ type: "result", subtype: "success", is_error: false, result: "Claude" }]
    vi.spyOn(console, "log").mockImplementation(() => {})
    const timers = vi.spyOn(globalThis, "setTimeout")
    expect(await oneShotLlm({ system: "s", user: "u", timeoutMs: 90_000 })).toBe("Claude")
    const delays = timers.mock.calls.map(([, ms]) => Number(ms)).filter((ms) => ms >= 1000)
    expect(delays).toContain(30_000)
    expect(Math.max(...delays)).toBe(30_000)
  })

  it("a provider that just failed is skipped for a few minutes while Claude can answer", async () => {
    choose("kimi")
    let now = 1_000_000
    vi.spyOn(Date, "now").mockImplementation(() => now)
    state.acp.mockRejectedValue(new Error("timeout"))
    state.events = [{ type: "result", subtype: "success", is_error: false, result: "Claude" }]
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    expect(await oneShotLlm({ system: "s", user: "u" })).toBe("Claude")
    now += 60_000
    expect(await oneShotLlm({ system: "s", user: "u" })).toBe("Claude")
    expect(state.acp).toHaveBeenCalledTimes(1)
    expect(log.mock.calls.some(([line]) => String(line).includes("kimi failed (недавно не ответил)"))).toBe(true)
    now += 3 * 60_000
    state.acp.mockResolvedValue("ответ Kimi")
    expect(await oneShotLlm({ system: "s", user: "u" })).toBe("ответ Kimi")
    expect(state.acp).toHaveBeenCalledTimes(2)
  })
})
