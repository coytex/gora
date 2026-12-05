import { describe, expect, it } from "vitest"
import { buildProviderAvailability } from "../../provider-availability"
import { createSubagentCatalog, cursorSubagentModels, type SubagentCatalogDependencies } from "../catalog"
import { validateSubagentCatalogSelection } from "../selection"
import { resolveSubagentSelection } from "../../../../shared/subagent-selection"

const snapshot = buildProviderAvailability({
  secrets: { cursorApiKey: "fake-cursor", codexApiKey: "fake-codex" },
  claudeCredentialPresent: true,
})
const dependencies = (overrides: Partial<SubagentCatalogDependencies> = {}): SubagentCatalogDependencies => ({
  availability: async () => snapshot,
  customAgents: () => [],
  secrets: async () => ({}),
  runtimeModels: async provider => ({ models: [{ id: `${provider}/future[effort=ultra]`, name: "Account model" }], defaultModelId: null }),
  ...overrides,
})

describe("managed subagent catalog projection", () => {
  it("discovers only the requested provider and retains opaque account model IDs", async () => {
    const get = createSubagentCatalog(dependencies({
      runtimeModels: async provider => {
        if (provider !== "codex") throw new Error("Unrelated provider was probed")
        return { models: [{ id: "family/model[thinking=max]/ultra", name: "Account model" }], defaultModelId: "family/model[thinking=max]/ultra" }
      },
    }))
    expect((await get({ provider: "codex" })).providers).toEqual([expect.objectContaining({
      id: "codex", codingSubagentSupported: true, available: true, modelSource: "runtime",
      models: [{ id: "family/model[thinking=max]/ultra", name: "Account model" }],
      defaultModelId: "family/model[thinking=max]/ultra", allowsCustomModel: false,
    })])
  })

  it("does not discover or pretend a model for an unconfigured provider", async () => {
    const get = createSubagentCatalog(dependencies({
      availability: async () => buildProviderAvailability({}),
      runtimeModels: async () => { throw new Error("Unconfigured credentials must not be probed") },
    }))
    expect((await get({ provider: "claude-code" })).providers[0]).toMatchObject({ available: false, configured: false, modelSource: "unavailable", models: [] })
  })

  it("reports discovery failure as unavailable without substituting a static model or leaking the error", async () => {
    const get = createSubagentCatalog(dependencies({ runtimeModels: async () => { throw new Error("Bearer fake-private-key") } }))
    const entry = (await get({ provider: "codex" })).providers[0]
    expect(entry).toMatchObject({ configured: true, available: false, modelSource: "unavailable", models: [] })
    expect(JSON.stringify(entry)).not.toContain("fake-private-key")
    expect(entry.detail).toMatch(/discovery|catalog/i)
  })

  it("uses a configured custom ACP model without claiming a complete runtime catalog", async () => {
    const get = createSubagentCatalog(dependencies({ customAgents: () => [{
      id: "gemini", providerId: "acp:gemini", label: "Gemini", command: "fake", args: [], envKeys: ["FAKE_KEY"],
      model: "gemini/future", template: null, enabled: true, installed: true, available: true, detail: null,
    }] }))
    const entry = (await get({ provider: "acp:gemini" })).providers[0]
    expect(entry).toMatchObject({ id: "acp:gemini", available: true, modelSource: "configured", models: [{ id: "gemini/future", name: "gemini/future" }], allowsCustomModel: true })
    expect(JSON.stringify(entry)).not.toContain("FAKE_KEY")
    expect(entry.detail).toMatch(/configured|catalog/i)
  })

  it("lists an enabled compatible endpoint as an API agent (openai:<id>) without its key", async () => {
    const get = createSubagentCatalog(dependencies({
      availability: async () => { throw new Error("An unsupported chat must not probe Cursor or another coding provider") },
      secrets: async () => ({ openaiCompatible: [{ id: "openai:local", name: "Local chat", baseUrl: "http://localhost:1", models: ["chat/model"], defaultModel: "chat/model", enabled: true, apiKey: "fake-private-key" }] }),
    }))
    const entry = (await get({ provider: "openai:local" })).providers[0]!
    expect(entry).toMatchObject({
      id: "openai:local", label: "Local chat", kind: "api-agent", codingSubagentSupported: true, available: true, state: "available",
      modelSource: "configured", models: [{ id: "chat/model", name: "chat/model" }], defaultModelId: "chat/model", allowsCustomModel: false,
    })
    expect(JSON.stringify(entry)).not.toContain("fake-private-key")
  })

  it("the full catalog lists chat connections as API agents next to the coding agents (Settings → Модели still lists them as chat engines)", async () => {
    const withLocal = buildProviderAvailability({
      secrets: { cursorApiKey: "fake-cursor", codexApiKey: "fake-codex", openaiCompatible: [{ id: "openai:lfm", name: "Мой сервер", baseUrl: "http://127.0.0.1:1", models: ["lfm2"], defaultModel: "lfm2", enabled: true, apiKey: "" }] },
      claudeCredentialPresent: true,
    })
    const catalog = await createSubagentCatalog(dependencies({ availability: async () => withLocal }))()
    const local = catalog.providers.find((p) => p.id === "openai:lfm")
    expect(local).toMatchObject({ codingSubagentSupported: true, available: true, kind: "api-agent", modelSource: "configured", models: [{ id: "lfm2" }] })
    expect(catalog.providers.filter((p) => p.codingSubagentSupported).map((p) => p.id)).toContain("openai:lfm")
  })

  it("honestly rejects unknown providers instead of selecting a canonical fallback", async () => {
    const entry = (await createSubagentCatalog(dependencies())({ provider: "made-up" })).providers[0]
    expect(entry).toMatchObject({ id: "made-up", codingSubagentSupported: false, available: false })
  })

  it("preserves supported Claude aliases and refuses an empty claimed runtime catalog", async () => {
    const get = createSubagentCatalog(dependencies({ runtimeModels: async () => ({ models: [{ id: "sonnet", name: "Current Sonnet" }], defaultModelId: null }) }))
    expect((await get({ provider: "claude-code" })).providers[0].models[0].id).toBe("sonnet")
    const empty = createSubagentCatalog(dependencies({ runtimeModels: async () => ({ models: [], defaultModelId: null }) }))
    expect((await empty({ provider: "codex" })).providers[0]).toMatchObject({ available: false, modelSource: "unavailable", models: [] })
  })

  it("does not expose responses from a changed runtime/credential scope", async () => {
    let changed = false
    const get = createSubagentCatalog(dependencies({
      runtimeModels: async () => { changed = true; return { models: [{ id: "old/model", name: "Old account" }], defaultModelId: null } },
      assertCurrentScope() { if (changed) throw new Error("Profile or credential scope changed") },
    }))
    await expect(get({ provider: "codex" })).rejects.toThrow(/scope|profile/i)
  })

  it("keeps Cursor's provider-current marker when Auto was not advertised", async () => {
    const discovered = cursorSubagentModels({ installed: true, authenticated: true, detail: null,
      models: [{ modelId: "account/future[effort=max]", name: "Account model" }] })
    expect(discovered.defaultModelId).toBeNull()
    const catalog = await createSubagentCatalog(dependencies({ runtimeModels: async () => discovered }))({ provider: "cursor" })
    expect(validateSubagentCatalogSelection(resolveSubagentSelection({ explicit: { provider: "cursor" } }), catalog.providers[0]))
      .toMatchObject({ provider: "cursor", model: undefined, modelSource: "provider-default" })
  })

  it("lists local model connections as coding agents (acp:local-*) with their server's models, and kinds for every entry", async () => {
    const withLocal = buildProviderAvailability({
      secrets: { cursorApiKey: "fake-cursor", codexApiKey: "fake-codex", openaiCompatible: [{ id: "openai:qwen38", name: "qwen38", baseUrl: "http://qwen38:8080/v1", models: [], defaultModel: null, enabled: true, apiKey: "" }] },
      claudeCredentialPresent: true, kimiCli: { installed: true, loggedIn: true },
    })
    const get = createSubagentCatalog(dependencies({
      availability: async () => withLocal,
      customAgents: () => [{ id: "lfm", providerId: "acp:lfm", label: "LFM", command: "npx", args: [], envKeys: [], model: "lfm2", template: "custom", enabled: true, installed: true, available: true, detail: null }],
      localAgents: async () => [
        { providerId: "acp:local-qwen38", label: "qwen38 · Qwen Code", available: true, detail: null, models: ["qwen3.6-27b"], defaultModelId: "qwen3.6-27b" },
        { providerId: "acp:local-ornith", label: "ornith · Qwen Code", available: false, detail: "The local server is not answering.", models: [], defaultModelId: null },
      ],
      kimiModels: () => [{ id: "kimi-code/k3", name: "K3" }],
    }))
    const catalog = await get()
    const kinds = Object.fromEntries(catalog.providers.filter(p => p.codingSubagentSupported).map(p => [p.id, p.kind]))
    expect(kinds).toMatchObject({
      "claude-code": "subscription", codex: "subscription", kimi: "subscription", cursor: "api",
      "acp:lfm": "custom-acp", "acp:local-qwen38": "local", "acp:local-ornith": "local",
    })
    expect(catalog.providers.find(p => p.id === "acp:local-qwen38")).toMatchObject({
      available: true, models: [{ id: "qwen3.6-27b", name: "qwen3.6-27b" }], defaultModelId: "qwen3.6-27b", allowsCustomModel: false,
      hint: expect.stringContaining("local model"),
    })
    expect(catalog.providers.find(p => p.id === "acp:local-ornith")).toMatchObject({ available: false, modelSource: "unavailable" })
    // A connection that lists no models cannot be an API agent yet.
    expect(catalog.providers.find(p => p.id === "openai:qwen38")).toMatchObject({ codingSubagentSupported: true, available: false, state: "unavailable", detail: expect.stringContaining("no models") })
    expect(catalog.providers.find(p => p.id === "claude-code")?.models[0]).toMatchObject({ efforts: ["low", "medium", "high", "xhigh", "max"] })
    expect(catalog.providers.find(p => p.id === "codex")?.hint).toMatch(/review/)
  })

  it("answers for one local coding agent and refuses a model its server does not serve", async () => {
    const get = createSubagentCatalog(dependencies({
      localAgents: async () => [{ providerId: "acp:local-qwen38", label: "qwen38 · Qwen Code", available: true, detail: null, models: ["qwen3.6-27b"], defaultModelId: "qwen3.6-27b" }],
    }))
    const entry = (await get({ provider: "acp:local-qwen38" })).providers[0]
    expect(entry).toMatchObject({ id: "acp:local-qwen38", kind: "local", available: true })
    expect(validateSubagentCatalogSelection(resolveSubagentSelection({ explicit: { provider: "acp:local-qwen38", model: "qwen3.6-27b" } }), entry))
      .toMatchObject({ provider: "acp:local-qwen38", model: "qwen3.6-27b" })
    expect(() => validateSubagentCatalogSelection(resolveSubagentSelection({ explicit: { provider: "acp:local-qwen38", model: "llama-70b" } }), entry))
      .toThrow(/not available/)
    expect(validateSubagentCatalogSelection(resolveSubagentSelection({ explicit: { provider: "acp:local-qwen38" } }), entry))
      .toMatchObject({ model: "qwen3.6-27b" })
    expect((await get({ provider: "acp:local-missing" })).providers[0]).toMatchObject({ codingSubagentSupported: false })
  })

  it("shows the Kimi Code CLI's models when Kimi runs on its own login", async () => {
    const withKimi = buildProviderAvailability({ secrets: {}, kimiCli: { installed: true, loggedIn: true } })
    const get = createSubagentCatalog(dependencies({ availability: async () => withKimi, kimiModels: () => [{ id: "kimi-code/k3", name: "K3" }] }))
    expect((await get({ provider: "kimi" })).providers[0]).toMatchObject({ available: true, models: [{ id: "kimi-code/k3", name: "K3" }], allowsCustomModel: true })
  })
})
