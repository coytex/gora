import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it, vi } from "vitest"

vi.mock("../../provider-credentials", () => ({ getProviderCredentialService: () => ({ peekSecrets: () => ({}) }) }))

import { isLocalCodingProviderId, localCodingProviderId } from "../../../../shared/local-coding"
import { listLocalCodingAgents, resolveLocalCodingAgent } from "../../local-coding-agents"
import { parseKimiCliDefaultModel, parseKimiCliModels } from "../kimi-models"
import { projectCatalog } from "../../models/config"
import { resolveModelChoice } from "../../../../shared/model-config"

const root = mkdtempSync(join(tmpdir(), "gora-local-coding-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))
function binDir(names: string[]): string {
  const dir = mkdtempSync(join(root, "bin-"))
  for (const name of names) writeFileSync(join(dir, name), "", { mode: 0o755 })
  return dir
}

const connection = (overrides: Record<string, unknown> = {}) => ({
  id: "openai:qwen38", name: "qwen38", baseUrl: "http://qwen38:8080/v1", apiKey: "secret-key",
  models: ["qwen3.6-27b", "qwen3-8b"], defaultModel: null, enabled: true, ...overrides,
}) as any

describe("local model connections as coding agents", () => {
  it("maps a connection id onto the custom ACP id space", () => {
    expect(localCodingProviderId("openai:qwen38")).toBe("acp:local-qwen38")
    expect(localCodingProviderId("openai:My_Server.v2")).toBe("acp:local-my-server-v2")
    expect(isLocalCodingProviderId("acp:local-qwen38")).toBe(true)
    expect(isLocalCodingProviderId("acp:lfm2-5-8b-qwen-code")).toBe(false)
    expect(isLocalCodingProviderId("openai:qwen38")).toBe(false)
  })

  it("lists every connection with its saved models and honest availability", () => {
    const agents = listLocalCodingAgents({ openaiCompatible: [connection(), connection({ id: "openai:ornith", name: "ornith", enabled: false })] }, true)
    expect(agents).toEqual([
      expect.objectContaining({ providerId: "acp:local-qwen38", connectionId: "openai:qwen38", models: ["qwen3.6-27b", "qwen3-8b"], model: "qwen3.6-27b", available: true }),
      expect.objectContaining({ providerId: "acp:local-ornith", available: false, detail: expect.stringContaining("disabled") }),
    ])
    expect(listLocalCodingAgents({ openaiCompatible: [connection()] }, false)[0]).toMatchObject({ available: false, detail: expect.stringContaining("Qwen Code") })
  })

  it("launches Qwen Code against the connection, the key in the environment only", () => {
    const qwen = binDir(["qwen"])
    const resolved = resolveLocalCodingAgent("acp:local-qwen38", { openaiCompatible: [connection({ defaultModel: "qwen3-8b" })] }, qwen)
    expect(resolved).toMatchObject({
      command: join(qwen, "qwen"),
      args: ["--acp", "--auth-type", "openai", "--openai-base-url", "http://qwen38:8080/v1"],
      env: { OPENAI_BASE_URL: "http://qwen38:8080/v1", OPENAI_API_KEY: "secret-key" },
      model: "qwen3-8b",
    })
    expect(resolved.args.join(" ")).not.toContain("secret-key")
  })

  it("falls back to npx, and refuses a missing or disabled connection with a readable reason", () => {
    const npx = binDir(["npx"])
    expect(resolveLocalCodingAgent("acp:local-qwen38", { openaiCompatible: [connection({ apiKey: "" })] }, npx)).toMatchObject({
      command: join(npx, "npx"), args: ["-y", "@qwen-code/qwen-code@latest", "--acp", "--auth-type", "openai", "--openai-base-url", "http://qwen38:8080/v1"],
      env: { OPENAI_API_KEY: "local" },
    })
    expect(() => resolveLocalCodingAgent("acp:local-gone", { openaiCompatible: [connection()] }, npx)).toThrow(/no longer exists/)
    expect(() => resolveLocalCodingAgent("acp:local-qwen38", { openaiCompatible: [connection({ enabled: false })] }, npx)).toThrow(/disabled/)
  })
})

describe("Kimi Code CLI models", () => {
  it("reads model tables, not their sub-tables or other sections", () => {
    const toml = `default_model = "kimi-code/kimi-for-coding"

[providers."managed:kimi-code"]
type = "kimi"

[models."kimi-code/kimi-for-coding"]
provider = "managed:kimi-code"
display_name = "K2.8 Preview"
support_efforts = [ "low", "high", "max" ]

[models."kimi-code/k3"]
display_name = "K3"

[models."kimi-code/k3".extra]
display_name = "not a model"

[thinking]
enabled = true
`
    expect(parseKimiCliModels(toml)).toEqual([
      { id: "kimi-code/kimi-for-coding", name: "K2.8 Preview" },
      { id: "kimi-code/k3", name: "K3" },
    ])
    expect(parseKimiCliModels("")).toEqual([])
  })

  it("lists a thinking model's ACP thinking values as its efforts", () => {
    const toml = `[models."kimi-code/k3"]
display_name = "K3"
capabilities = [ "thinking" ]
support_efforts = [ "low", "high", "max" ]

[models."kimi-code/k2"]
capabilities = [ "thinking" ]
`
    expect(parseKimiCliModels(toml)).toEqual([
      {
        id: "kimi-code/k3", name: "K3", efforts: ["off", "low", "high", "max"], ultra: "fanout",
        reasoning: { levels: ["off", "low", "high", "max"], defaultLevel: null, ultra: "fanout" },
      },
      { id: "kimi-code/k2", name: "kimi-code/k2", efforts: ["off", "on"], reasoning: { levels: ["off", "on"], defaultLevel: "on", ultra: null } },
    ])
  })

  it("names the config's default model by its key", () => {
    const models = `[models."kimi-code/k3.1-pro"]\ndisplay_name = "K3.1"\n\n[models."kimi-code/k3"]\n`
    expect(parseKimiCliDefaultModel(`default_model = "kimi-code/k3.1-pro"\n${models}`)).toBe("kimi-code/k3.1-pro")
    expect(parseKimiCliDefaultModel(`default_model = "k3"\n${models}`)).toBe("kimi-code/k3")
    expect(parseKimiCliDefaultModel(`default_model = "gone"\n${models}`)).toBeNull()
    expect(parseKimiCliDefaultModel(models)).toBeNull()
  })

  it("Settings → Модели gets Kimi's real levels, so a chosen level reaches the engine (was: Быстро/Обычно/Глубоко that did nothing)", () => {
    const toml = `default_model = "kimi-code/k3.1-pro"

[models."kimi-code/k3.1-pro"]
display_name = "K3.1 Pro"
capabilities = [ "always_thinking" ]
support_efforts = [ "low", "high", "max" ]
default_effort = "high"

[models."kimi-code/k2"]
capabilities = [ "thinking" ]
`
    const catalog = projectCatalog([{
      id: "kimi", label: "Kimi", codingSubagentSupported: true, configured: true, available: true, detail: null, modelSource: "configured",
      models: parseKimiCliModels(toml), supportsProviderDefault: true, defaultModelId: null, ownDefaultModelId: parseKimiCliDefaultModel(toml),
      allowsCustomModel: true, stale: false,
    }])
    const kimi = catalog.providers.find((p) => p.id === "kimi")!
    expect(kimi.ownDefaultModel).toBe("kimi-code/k3.1-pro")
    expect(kimi.defaultModel).toBeUndefined()
    expect(kimi.models.find((m) => m.id === "kimi-code/k3.1-pro")!.reasoning).toEqual({ levels: ["low", "high", "max"], defaultLevel: "high", ultra: "fanout" })
    expect(kimi.models.find((m) => m.id === "kimi-code/k2")!.reasoning).toEqual({ levels: ["off", "on"], defaultLevel: "on", ultra: null })
    // A level picked in the level editor is what the engine gets.
    expect(resolveModelChoice({ provider: "kimi", model: "kimi-code/k3.1-pro", effort: "deep", level: "max" }, catalog))
      .toMatchObject({ modelId: "kimi-code/k3.1-pro", reasoning: { level: "max", ultra: false } })
    // An older stored «Глубоко» / «Быстро» maps onto the model's own levels instead of nothing.
    expect(resolveModelChoice({ provider: "kimi", model: "kimi-code/k3.1-pro", effort: "deep" }, catalog).reasoning).toEqual({ level: "max", ultra: false })
    expect(resolveModelChoice({ provider: "kimi", model: "kimi-code/k3.1-pro", effort: "fast" }, catalog).reasoning).toEqual({ level: "low", ultra: false })
    // «Модель по умолчанию»: the levels of the config's default model, and the model stays unnamed.
    expect(resolveModelChoice({ provider: "kimi", model: null, effort: "normal", level: "xhigh" }, catalog))
      .toEqual({ provider: "kimi", modelId: null, reasoning: { level: "high", ultra: false } })
    expect(resolveModelChoice({ provider: "kimi", model: null, effort: "normal", ultra: true }, catalog))
      .toEqual({ provider: "kimi", modelId: null, reasoning: { level: null, ultra: true } })
  })
})
