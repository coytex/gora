import { describe, expect, it, vi } from "vitest"
import { findModelOption, reportedAcpSessionModel, syncAcpSessionModel } from "../session-model"
import { kimiConfiguredModel } from "../reasoning"

const OPTIONS = (current: string) => [
  { type: "select", id: "model", name: "Model", category: "model", currentValue: current, options: ["kimi-code/k3", "kimi-code/k3.1-pro"].map((value) => ({ value, name: value })) },
  { type: "select", id: "thinking", category: "thought_level", currentValue: "high", options: [] },
]

/** The parts of the library's provider this reads: its model (session, answer to session/new, connection). */
function provider(init: { sessionId?: string | null; response?: unknown; set?: (params: any) => Promise<unknown> }) {
  const set = init.set ?? vi.fn(async (params: any) => ({ configOptions: OPTIONS(params.value) }))
  return {
    p: { getSessionId: () => init.sessionId ?? null, model: { sessionId: init.sessionId ?? null, sessionResponse: init.response, connection: { setSessionConfigOption: set } } } as any,
    set: set as ReturnType<typeof vi.fn>,
  }
}
const log = () => ({ debug: vi.fn(), warn: vi.fn() })
const DEFAULT = () => "kimi-code/k3.1-pro"

describe("syncAcpSessionModel", () => {
  it("Kimi's configured default reaches a session that started on another model (the cached chat after the owner changed the default)", async () => {
    const { p, set } = provider({ sessionId: "s1", response: { sessionId: "s1", configOptions: OPTIONS("kimi-code/k3") } })
    const reported = await syncAcpSessionModel(p, { engine: "kimi", model: "", configuredDefault: DEFAULT, log: log() })
    expect(set).toHaveBeenCalledWith({ sessionId: "s1", configId: "model", value: "kimi-code/k3.1-pro" })
    expect(reported).toBe("kimi-code/k3.1-pro")
    expect(reportedAcpSessionModel(p)).toBe("kimi-code/k3.1-pro")
  })

  it("an explicit model of the chat wins over the configured default", async () => {
    const { p, set } = provider({ sessionId: "s1", response: { sessionId: "s1", configOptions: OPTIONS("kimi-code/k3.1-pro") } })
    expect(await syncAcpSessionModel(p, { engine: "kimi", model: "kimi-code/k3", configuredDefault: DEFAULT, log: log() })).toBe("kimi-code/k3")
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ value: "kimi-code/k3" }))
  })

  it("a session already on the model is left alone, and its model is the one reported", async () => {
    const { p, set } = provider({ sessionId: "s1", response: { sessionId: "s1", configOptions: OPTIONS("kimi-code/k3.1-pro") } })
    expect(await syncAcpSessionModel(p, { engine: "kimi", model: "", configuredDefault: DEFAULT, log: log() })).toBe("kimi-code/k3.1-pro")
    expect(set).not.toHaveBeenCalled()
  })

  it("a resumed session (the library keeps no answer for it) is set once, then known", async () => {
    const { p, set } = provider({ sessionId: "s2", response: { sessionId: "s2" } })
    await syncAcpSessionModel(p, { engine: "kimi", model: "", configuredDefault: DEFAULT, log: log() })
    await syncAcpSessionModel(p, { engine: "kimi", model: "", configuredDefault: DEFAULT, log: log() })
    expect(set).toHaveBeenCalledTimes(1)
  })

  it("a model the agent does not offer, or a refusal, leaves the session where it is", async () => {
    const warn = log()
    const offered = provider({ sessionId: "s3", response: { sessionId: "s3", configOptions: OPTIONS("kimi-code/k3") } })
    expect(await syncAcpSessionModel(offered.p, { engine: "kimi", model: "gone", log: warn })).toBe("kimi-code/k3")
    expect(offered.set).not.toHaveBeenCalled()
    const refused = provider({ sessionId: "s4", response: { sessionId: "s4", configOptions: OPTIONS("kimi-code/k3") }, set: async () => { throw new Error("nope") } })
    expect(await syncAcpSessionModel(refused.p, { engine: "kimi", model: "", configuredDefault: DEFAULT, log: warn })).toBe("kimi-code/k3")
    expect(warn.warn).toHaveBeenCalledTimes(2)
  })

  it("an agent without a model option, or without a wanted model, is not touched", async () => {
    const none = provider({ sessionId: "s5", response: { sessionId: "s5", configOptions: [{ id: "mode", currentValue: "x", options: [] }] } })
    expect(await syncAcpSessionModel(none.p, { engine: "kimi", model: "", configuredDefault: DEFAULT, log: log() })).toBeNull()
    expect(none.set).not.toHaveBeenCalled()
    const other = provider({ sessionId: "s6", response: { sessionId: "s6", configOptions: OPTIONS("kimi-code/k3") } })
    expect(await syncAcpSessionModel(other.p, { engine: "opencode", model: "", log: log() })).toBe("kimi-code/k3")
    expect(other.set).not.toHaveBeenCalled()
    expect(await syncAcpSessionModel(provider({ sessionId: null }).p, { engine: "kimi", model: "", log: log() })).toBeNull()
  })
})

describe("model options and config", () => {
  it("finds the model option and its values", () => {
    expect(findModelOption(OPTIONS("kimi-code/k3"))).toEqual({ id: "model", current: "kimi-code/k3", values: ["kimi-code/k3", "kimi-code/k3.1-pro"] })
    expect(findModelOption(undefined)).toBeNull()
  })
  it("reads Kimi's default model from config.toml", () => {
    expect(kimiConfiguredModel(() => 'default_model = "kimi-code/k3.1-pro"\n[models."kimi-code/k3"]\n')).toBe("kimi-code/k3.1-pro")
    expect(kimiConfiguredModel(() => null)).toBeNull()
  })
})
