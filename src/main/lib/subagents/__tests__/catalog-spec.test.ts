/**
 * The registry agents in the managed subagent catalog and in provider availability: OpenCode and Qwen Code keep their ids and
 * gain discovered models and their own availability, Antigravity and Grok are listed as acp:<id> providers with the hint,
 * cost kind and models their specs and capability records give.
 */
import { describe, expect, it } from "vitest"
import { buildProviderAvailability } from "../../provider-availability"
import { createSubagentCatalog, type SubagentCatalogDependencies } from "../catalog"
import { FALLBACK_ORDER, pickFallback } from "../routing"
import { providerHint, providerKind } from "../provider-hints"
import { slotKind } from "../../project-orchestrator/concurrency"
import { getAcpAgentSpec } from "../../acp-agents/specs"

const nativeUp = { installed: true, available: true, detail: null, reason: null }
const nativeDown = { installed: false, available: false, detail: "OpenCode is not installed. Install it in Settings → ACP agents.", reason: "runtime-missing" as const }

const dependencies = (overrides: Partial<SubagentCatalogDependencies> = {}, native: Parameters<typeof buildProviderAvailability>[0]["nativeAcp"] = {}): SubagentCatalogDependencies => ({
  availability: async () => buildProviderAvailability({ secrets: {}, nativeAcp: native }),
  customAgents: () => [],
  secrets: async () => ({}),
  runtimeModels: async () => { throw new Error("not probed") },
  specStatus: () => ({ available: true, configured: true, detail: null }),
  ...overrides,
})

describe("provider availability of OpenCode and Qwen Code", () => {
  it("without an OpenRouter key they are available on their own auth once installed", () => {
    const snapshot = buildProviderAvailability({ secrets: {}, nativeAcp: { opencode: nativeUp, qwen: nativeDown } })
    expect(snapshot.providers.opencode).toMatchObject({ available: true, configured: true, credentialSource: "cli" })
    expect(snapshot.providers.qwen).toMatchObject({ available: false, reason: "runtime-missing" })
    expect(snapshot.availableProviderIds).toContain("opencode")
  })

  it("an OpenRouter key keeps them available as before, installed or not", () => {
    const snapshot = buildProviderAvailability({
      secrets: { customModel: { model: "x/y", baseUrl: "https://openrouter.ai/api/v1", token: "sk-or" } },
      nativeAcp: { opencode: nativeDown },
    })
    expect(snapshot.providers.opencode).toMatchObject({ available: true, credentialSource: "settings" })
  })

  it("with no information about the native route they read as before: only OpenRouter makes them available", () => {
    expect(buildProviderAvailability({ secrets: {} }).providers.opencode.available).toBe(false)
  })
})

describe("the catalog", () => {
  it("lists Antigravity and Grok as providers with their spec's cost kind and hint", async () => {
    const providers = (await createSubagentCatalog(dependencies())()).providers
    const grok = providers.find((p) => p.id === "acp:grok")!
    const agy = providers.find((p) => p.id === "acp:antigravity")!
    expect(grok).toMatchObject({ label: "Grok Build", kind: "subscription", codingSubagentSupported: true, available: true, supportsProviderDefault: true })
    expect(grok.hint).toBe(getAcpAgentSpec("grok")!.hint)
    expect(agy).toMatchObject({ label: "Google Antigravity", kind: "subscription" })
  })

  it("an agent that is not installed or signed in is listed as not available, with the reason", async () => {
    const get = createSubagentCatalog(dependencies({ specStatus: () => ({ available: false, configured: false, detail: "Grok Build is not installed. Install it in Settings → ACP agents." }) }))
    const entry = (await get({ provider: "acp:grok" })).providers[0]!
    expect(entry).toMatchObject({ available: false, configured: false, state: "not-configured", modelSource: "unavailable", models: [] })
    expect(entry.status).toContain("not installed")
  })

  it("the models an agent said about itself are the catalog's, with their reasoning levels", async () => {
    const get = createSubagentCatalog(dependencies({
      specModels: async () => ({
        models: [{ id: "grok-4.6", name: "Grok 4.6", reasoning: { levels: ["low", "medium", "high", "xhigh"], defaultLevel: "high", ultra: null } }, { id: "grok-4.5", name: "Grok 4.5" }],
        defaultModelId: "grok-4.6", stale: false,
      }),
    }))
    const entry = (await get({ provider: "acp:grok" })).providers[0]!
    expect(entry).toMatchObject({ modelSource: "runtime", defaultModelId: "grok-4.6", allowsCustomModel: true, stale: false })
    expect(entry.models.map((m) => m.id)).toEqual(["grok-4.6", "grok-4.5"])
    expect(entry.models[0]!.reasoning!.levels).toEqual(["low", "medium", "high", "xhigh"])
  })

  it("an agent that has told nothing yet is still usable: no models listed, its own default", async () => {
    const entry = (await createSubagentCatalog(dependencies({ specModels: async () => null }))({ provider: "acp:antigravity" })).providers[0]!
    expect(entry).toMatchObject({ available: true, modelSource: "configured", models: [], supportsProviderDefault: true })
  })

  it("OpenCode's discovered models replace the single configured one; a discovery that fails falls back to it", async () => {
    const native = { opencode: nativeUp }
    const found = await createSubagentCatalog(dependencies({ specModels: async () => ({ models: [{ id: "opencode/big-pickle", name: "Big Pickle" }], defaultModelId: "opencode/big-pickle", stale: false }) }, native))({ provider: "opencode" })
    expect(found.providers[0]).toMatchObject({ id: "opencode", modelSource: "runtime", models: [{ id: "opencode/big-pickle", name: "Big Pickle" }], defaultModelId: "opencode/big-pickle" })
    const failed = await createSubagentCatalog(dependencies({ specModels: async () => { throw new Error("no") } }, native))({ provider: "opencode" })
    expect(failed.providers[0]).toMatchObject({ id: "opencode", available: true, modelSource: "configured" })
  })

  it("without the registry wired (tests of other callers) the list is what it always was", async () => {
    const { specStatus: _unused, ...rest } = dependencies()
    const providers = (await createSubagentCatalog(rest)()).providers
    expect(providers.some((p) => p.id.startsWith("acp:"))).toBe(false)
    expect((await createSubagentCatalog(rest)({ provider: "acp:grok" })).providers[0]).toMatchObject({ codingSubagentSupported: false })
  })
})

describe("hints, cost, routing", () => {
  it("come from the specs", () => {
    expect(providerKind("opencode")).toBe("api")
    expect(providerKind("qwen")).toBe("api")
    expect(providerKind("acp:grok")).toBe("subscription")
    expect(providerKind("acp:my-own")).toBe("custom-acp")
    expect(providerHint("opencode", "api")).toBe(getAcpAgentSpec("opencode")!.hint)
    expect(providerHint("acp:antigravity", "subscription")).toContain("Antigravity")
    expect(providerHint("cursor", "api")).toBe("Cursor agent with the account's models.")
  })

  it("the fallback order has every registry agent after the subscription engines, once", () => {
    expect(FALLBACK_ORDER.slice(0, 4)).toEqual(["claude-code", "kimi", "codex", "cursor"])
    expect(FALLBACK_ORDER).toEqual(expect.arrayContaining(["opencode", "qwen", "acp:antigravity", "acp:grok"]))
    expect(new Set(FALLBACK_ORDER).size).toBe(FALLBACK_ORDER.length)
  })

  it("a task can fall back to a registry agent when nothing before it is usable", async () => {
    const catalog = await createSubagentCatalog(dependencies({
      availability: async () => buildProviderAvailability({ secrets: {} }),
      specModels: async () => null,
    }))()
    expect(pickFallback(catalog, [], "claude-code", { includeApiAgents: false })?.id).toBe("acp:antigravity")
  })

  it("subscription-billed registry agents share the owner's plan windows; the others are not held back like that", () => {
    expect(slotKind("acp:grok")).toBe("subscription")
    expect(slotKind("acp:antigravity")).toBe("subscription")
    expect(slotKind("opencode")).toBe("other")
  })
})
