import { describe, expect, it } from "vitest"
import { buildProviderAvailability } from "../../provider-availability"
import { createSubagentCatalog, type SubagentCatalogDependencies } from "../catalog"
import { parseKimiCliModels } from "../kimi-models"
import { validateSubagentCatalogSelection } from "../selection"
import { resolveSubagentSelection } from "../../../../shared/subagent-selection"
import { localCodingProviderId } from "../../../../shared/local-coding"
import { resolveLocalCodingAgent } from "../../local-coding-agents"

const connection = { id: "openai:qwen38" as const, name: "Qwen 3.8", baseUrl: "http://qwen38:8080/v1", models: ["qwen3.8-27b"], defaultModel: "qwen3.8-27b", enabled: true, apiKey: "fake-local-key" }
const snapshot = buildProviderAvailability({
  secrets: { cursorApiKey: "fake-cursor", codexApiKey: "fake-codex", openaiCompatible: [connection] },
  claudeCredentialPresent: true,
})
// Kimi signed in through its own CLI (no Gora API model).
const withKimi = { ...snapshot, providers: { ...snapshot.providers, kimi: { ...snapshot.providers.kimi, configured: true, available: true, detail: null } } }
const deps = (overrides: Partial<SubagentCatalogDependencies> = {}): SubagentCatalogDependencies => ({
  availability: async () => withKimi,
  customAgents: () => [{
    id: "lfm", providerId: "acp:lfm", label: "LFM", command: "npx", args: [], envKeys: [],
    model: "lfm2.5", template: "custom", enabled: true, installed: true, available: true, detail: null,
  }],
  secrets: async () => ({}),
  runtimeModels: async provider => ({ models: [{ id: provider === "codex" ? "gpt-6-luna[high]" : "opus", name: "m" }], defaultModelId: null }),
  localAgents: async () => [{
    providerId: "acp:local-qwen38", label: "Qwen 3.8 · Qwen Code", available: true, detail: null,
    models: ["qwen3.8-27b", "qwen3.8-27b-fast"], defaultModelId: "qwen3.8-27b",
  }],
  kimiModels: () => [{ id: "kimi-code/kimi-for-coding", name: "K2.8 Preview" }],
  ...overrides,
})

const KIMI_TOML = `default_model = "kimi-code/kimi-for-coding"

[providers."managed:kimi-code"]
type = "kimi"

[models."kimi-code/kimi-for-coding"]
provider = "managed:kimi-code"
display_name = "K2.8 Preview"

[models."kimi-code/k3"]
display_name = "K3"

[models."kimi-code/k3".extra]
display_name = "not a model"
`

describe("coding catalog of every connected engine", () => {
  it("lists Claude, Codex, Kimi, custom ACP and local models with kind and hint", async () => {
    const catalog = await createSubagentCatalog(deps())()
    const coding = catalog.providers.filter(p => p.codingSubagentSupported)
    expect(coding.map(p => p.id)).toEqual(expect.arrayContaining(["claude-code", "codex", "kimi", "acp:lfm", "acp:local-qwen38"]))
    expect(coding.find(p => p.id === "acp:local-qwen38")).toMatchObject({
      kind: "local", available: true, models: [{ id: "qwen3.8-27b", name: "qwen3.8-27b" }, { id: "qwen3.8-27b-fast", name: "qwen3.8-27b-fast" }],
      defaultModelId: "qwen3.8-27b", allowsCustomModel: false,
    })
    expect(coding.find(p => p.id === "acp:lfm")).toMatchObject({ kind: "custom-acp" })
    expect(coding.find(p => p.id === "claude-code")?.models[0]?.efforts).toEqual(["low", "medium", "high", "xhigh", "max"])
    expect(coding.find(p => p.id === "kimi")?.models).toEqual([{ id: "kimi-code/kimi-for-coding", name: "K2.8 Preview" }])
    for (const p of coding.filter(p => p.available)) expect(p.hint).toBeTruthy()
    // The chat endpoint itself is an API agent (Gora's own loop), beside its Qwen Code wrapper.
    expect(catalog.providers.find(p => p.id === "openai:qwen38")).toMatchObject({ codingSubagentSupported: true, kind: "api-agent" })
    expect(JSON.stringify(catalog)).not.toContain("fake-local-key")
  })

  it("a local model is a valid managed subagent, an unknown model on it is not", async () => {
    const entry = (await createSubagentCatalog(deps())({ provider: "acp:local-qwen38" })).providers[0]
    expect(validateSubagentCatalogSelection(resolveSubagentSelection({ explicit: { provider: "acp:local-qwen38", model: "qwen3.8-27b-fast" } }), entry))
      .toMatchObject({ provider: "acp:local-qwen38", model: "qwen3.8-27b-fast" })
    expect(() => validateSubagentCatalogSelection(resolveSubagentSelection({ explicit: { provider: "acp:local-qwen38", model: "opus" } }), entry))
      .toThrow(/not available/)
  })

  it("an unreachable local server is listed as unavailable", async () => {
    const catalog = await createSubagentCatalog(deps({
      localAgents: async () => [{ providerId: "acp:local-qwen38", label: "Qwen", available: false, detail: "The local server is not answering.", models: [], defaultModelId: null }],
    }))({ provider: "acp:local-qwen38" })
    expect(catalog.providers[0]).toMatchObject({ available: false, modelSource: "unavailable" })
  })

  it("names Kimi's own default model for its levels without making it the model that is passed", async () => {
    const kimi = (await createSubagentCatalog(deps({ kimiModels: () => parseKimiCliModels(KIMI_TOML), kimiDefaultModel: () => "kimi-code/kimi-for-coding" }))({ provider: "kimi" })).providers[0]!
    expect(kimi).toMatchObject({ defaultModelId: null, ownDefaultModelId: "kimi-code/kimi-for-coding" })
    // An omitted model stays omitted: Kimi picks its default itself.
    expect(validateSubagentCatalogSelection(resolveSubagentSelection({ explicit: { provider: "kimi" } }), kimi).model).toBeUndefined()
    // A default the config's model list does not have is not named.
    const other = (await createSubagentCatalog(deps({ kimiDefaultModel: () => "gone" }))({ provider: "kimi" })).providers[0]!
    expect(other).not.toHaveProperty("ownDefaultModelId")
  })

  it("reads Kimi Code CLI models from its config", () => {
    expect(parseKimiCliModels(KIMI_TOML)).toEqual([
      { id: "kimi-code/kimi-for-coding", name: "K2.8 Preview" },
      { id: "kimi-code/k3", name: "K3" },
    ])
  })
})

describe("local model connections as Qwen Code agents", () => {
  it("derives an ACP id per connection", () => {
    expect(localCodingProviderId("openai:qwen38")).toBe("acp:local-qwen38")
    expect(localCodingProviderId("openai:LFM_2.5")).toBe("acp:local-lfm-2-5")
  })

  it("launches Qwen Code against the connection with the key in the environment only", () => {
    const resolved = resolveLocalCodingAgent("acp:local-qwen38", { openaiCompatible: [connection] }, process.env.PATH)
    expect(resolved.args).toEqual(expect.arrayContaining(["--acp", "--auth-type", "openai", "--openai-base-url", "http://qwen38:8080/v1"]))
    expect(resolved.args.join(" ")).not.toContain("fake-local-key")
    expect(resolved.env).toMatchObject({ OPENAI_API_KEY: "fake-local-key", OPENAI_BASE_URL: "http://qwen38:8080/v1" })
    expect(resolved.model).toBe("qwen3.8-27b")
  })

  it("refuses a disabled or missing connection with a readable reason", () => {
    expect(() => resolveLocalCodingAgent("acp:local-qwen38", { openaiCompatible: [{ ...connection, enabled: false }] }, process.env.PATH)).toThrow(/disabled/)
    expect(() => resolveLocalCodingAgent("acp:local-gone", { openaiCompatible: [connection] }, process.env.PATH)).toThrow(/no longer exists/)
  })
})
