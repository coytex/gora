import { describe, expect, it } from "vitest"
import type { ModelCatalog } from "./model-config"
import { composeProviderRows, type ProviderRowsOverview } from "./provider-rows"
import { PROVIDER_PRESETS, getProviderPreset, keyLooksUnusual, presetForBaseUrl } from "./provider-presets"

const overview = (patch: Partial<ProviderRowsOverview> = {}): ProviderRowsOverview => ({
  claude: { connected: true, via: "subscription", accountName: "Claude subscription", accountCount: 2, customModel: null, endpointBaseUrl: null },
  availability: { providers: { codex: { available: false, credentialSource: null } } },
  cursor: { connected: false, cliInstalled: false },
  kimi: { installed: true, loggedIn: true, available: true, apiKey: null },
  openRouter: { connected: false },
  customAgents: [{ providerId: "acp:lfm", label: "LFM Qwen Code", command: "qwen", enabled: true, installed: true }],
  ...patch,
})
const entry = (id: string, count: number, extra: Partial<ModelCatalog["providers"][number]> = {}) => ({ id, label: id, available: true, reason: null, purposes: ["hub" as const], models: Array.from({ length: count }, (_, i) => ({ id: `${id}-${i}`, name: `${id}-${i}`, blurb: "", variants: {} })), ...extra })
const catalog: ModelCatalog = { providers: [entry("claude-code", 4), entry("kimi", 3), entry("openai:outrun", 6, { totalModels: 107, kind: "local" }), entry("openai:down", 0, { available: false, reason: "Не отвечает", kind: "local" })] }
const compatible = [
  { id: "openai:outrun" as const, name: "Outrun", baseUrl: "https://api.outrun.to/v1", models: ["a"], defaultModel: "a", enabled: true, hasApiKey: true, presetId: "outrun" },
  { id: "openai:down" as const, name: "Hermes", baseUrl: "http://qwen:8080/v1", models: [], defaultModel: null, enabled: true, hasApiKey: false },
  { id: "openai:off" as const, name: "Off", baseUrl: "http://x:8080/v1", models: ["m"], defaultModel: "m", enabled: false, hasApiKey: false },
]

describe("composeProviderRows", () => {
  it("lists built-ins first (grey when not connected), then connections, then ACP agents", () => {
    const rows = composeProviderRows({ overview: overview(), compatible, catalog, effective: {} })
    expect(rows.map(r => `${r.kind}:${r.id}:${r.status}`)).toEqual([
      "claude:claude-code:ok", "kimi:kimi:ok", "codex:codex:off", "cursor:cursor:off",
      "compatible:openai:outrun:ok", "compatible:openai:down:down", "compatible:openai:off:disabled", "acp:acp:lfm:ok",
    ])
    expect(rows[0]).toMatchObject({ via: "accounts", detail: "2", modelCount: 4 })
    expect(rows[2]).toMatchObject({ via: null, modelCount: null })
  })

  it("shows shown/total model counts, host and why a server is down", () => {
    const rows = composeProviderRows({ overview: overview(), compatible, catalog, effective: {} })
    const outrun = rows.find(r => r.id === "openai:outrun")!
    expect(outrun).toMatchObject({ via: "key", detail: "api.outrun.to", modelCount: 6, modelTotal: 107, presetId: "outrun", hasApiKey: true })
    expect(rows.find(r => r.id === "openai:down")).toMatchObject({ status: "down", reason: "Не отвечает", via: "server", detail: "qwen:8080" })
    expect(rows.find(r => r.id === "openai:off")).toMatchObject({ status: "disabled", modelCount: null })
  })

  it("«Используется для» follows the models config, one row per provider id", () => {
    const rows = composeProviderRows({
      overview: overview(), compatible, catalog,
      effective: { hub: { choice: { provider: "claude-code" } }, voice: { choice: { provider: "claude-code" } }, tasks: { choice: { provider: "kimi" } }, oneshot: { choice: null } },
    })
    expect(rows.find(r => r.id === "claude-code")!.usedFor).toEqual(["hub", "voice"])
    expect(rows.find(r => r.id === "kimi")!.usedFor).toEqual(["tasks"])
    expect(rows.find(r => r.id === "codex")!.usedFor).toEqual([])
  })

  it("marks the provider whose Anthropic endpoint Claude Code runs on", () => {
    const slot = overview({ claude: { connected: true, via: "custom-endpoint", accountName: null, accountCount: 0, customModel: { model: "claude-sonnet-4-6", baseUrl: "https://api.outrun.to" }, endpointBaseUrl: "https://api.outrun.to" } })
    const rows = composeProviderRows({ overview: slot, compatible, catalog, effective: {} })
    expect(rows[0]).toMatchObject({ via: "endpoint", detail: "api.outrun.to" })
    expect(rows.find(r => r.id === "openai:outrun")!.claudeCode).toBe(true)
    expect(rows.find(r => r.id === "openai:down")!.claudeCode).toBe(false)
    // A provider added before presets existed is recognised by its address.
    const old = composeProviderRows({ overview: slot, compatible: [{ ...compatible[0]!, presetId: undefined }], catalog, effective: {} })
    expect(old.find(r => r.id === "openai:outrun")).toMatchObject({ presetId: "outrun", claudeCode: true })
  })

  it("never carries a key or token", () => {
    const rows = composeProviderRows({ overview: overview(), compatible, catalog, effective: {} })
    expect(JSON.stringify(rows)).not.toMatch(/"apiKey"|"token"/)
  })
})

describe("provider presets", () => {
  it("are plain data with unique ids and valid HTTP(S) roots", () => {
    expect(new Set(PROVIDER_PRESETS.map(p => p.id)).size).toBe(PROVIDER_PRESETS.length)
    for (const preset of PROVIDER_PRESETS) {
      expect(() => new URL(preset.baseUrl)).not.toThrow()
      expect(preset.baseUrl.endsWith("/")).toBe(false)
      if (preset.anthropicBaseUrl) expect(() => new URL(preset.anthropicBaseUrl!)).not.toThrow()
    }
  })

  it("has Outrun with its OpenAI root and the bare-host Anthropic endpoint", () => {
    expect(getProviderPreset("outrun")).toMatchObject({ baseUrl: "https://api.outrun.to/v1", anthropicBaseUrl: "https://api.outrun.to" })
    expect(presetForBaseUrl("https://API.outrun.to/v1/")?.id).toBe("outrun")
    expect(presetForBaseUrl("https://nowhere.test/v1")).toBeUndefined()
  })

  it("own-server presets need no key; a key prefix mismatch is only a hint", () => {
    expect(PROVIDER_PRESETS.filter(p => p.group === "own-server").every(p => p.keyOptional)).toBe(true)
    expect(keyLooksUnusual(getProviderPreset("openrouter"), "sk-abc")).toBe(true)
    expect(keyLooksUnusual(getProviderPreset("openrouter"), "sk-or-abc")).toBe(false)
    expect(keyLooksUnusual(getProviderPreset("outrun"), "anything")).toBe(false)
  })
})
