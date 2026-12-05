import { describe, expect, it } from "vitest"
import { createManagedSubagentSelectionResolver, type ManagedSubagentSelectionDependencies } from "../selection"
import { emptyRoutingPolicy, type EffectiveRoutingPolicy } from "../../../../shared/subagent-routing"
import type { SubagentCatalog, SubagentCatalogEntry, SubagentDefaultPolicy } from "../../../../shared/subagent-selection"

const entry = (id: string, models: string[], extra: Partial<SubagentCatalogEntry> = {}): SubagentCatalogEntry => ({
  id, label: id, codingSubagentSupported: true, available: true, configured: true, detail: null, modelSource: "runtime",
  models: models.map((name) => ({ id: name, name })), supportsProviderDefault: true, defaultModelId: models[0] ?? null,
  allowsCustomModel: false, stale: false, kind: "subscription", ...extra,
})
const policy = (patch: Partial<EffectiveRoutingPolicy> = {}): EffectiveRoutingPolicy => {
  const { version: _v, ...base } = emptyRoutingPolicy()
  return { ...base, revisionKey: "1:0", ...patch }
}
const settingsDefault: SubagentDefaultPolicy = { provider: "claude-code", model: null, revision: 1, updatedAt: 1 }
const resolver = (catalog: SubagentCatalog, rules: EffectiveRoutingPolicy | null, defaults: SubagentDefaultPolicy | null = settingsDefault) => {
  const asked: Array<{ provider?: string }> = []
  const deps: ManagedSubagentSelectionDependencies = {
    defaults: () => defaults, profileKey: () => "p",
    catalog: async (input) => { asked.push(input); return input.provider ? { providers: catalog.providers.filter((item) => item.id === input.provider) } : catalog },
    routing: () => ({ policy: rules, overrides: null }),
  }
  return Object.assign(createManagedSubagentSelectionResolver(deps), { asked })
}
const full = (): SubagentCatalog => ({
  providers: [
    entry("claude-code", ["opus", "sonnet", "haiku"], { defaultModelId: null }),
    entry("codex", ["gpt-6[medium]", "gpt-6[high]"]),
    entry("kimi", ["kimi-code/k3"], { defaultModelId: null, ownDefaultModelId: "kimi-code/k3", modelSource: "configured", allowsCustomModel: true }),
  ],
})
const limited = { limited: { until: 9, text: "limited until later" } }

describe("Task children through the routing gate", () => {
  it("with no policy, no kind and a usable default, nothing is routed (the plain path)", async () => {
    const resolve = resolver(full(), policy())
    expect(await resolve({})).toMatchObject({ provider: "claude-code", source: "profile" })
    expect(resolve.asked).toEqual([{ provider: "claude-code", signal: undefined }])
  })

  it("refuses a named engine the owner forbids, with the allowed ones", async () => {
    const resolve = resolver(full(), policy({ forbid: [{ provider: "codex" }] }))
    await expect(resolve({ explicit: { provider: "codex", model: "gpt-6[high]" } })).rejects.toThrow(/Refused by the owner's routing policy.*forbidden list.*Allowed now: .*claude-code/)
  })

  it("a forbidden default is replaced by the next allowed engine and the Task is told", async () => {
    const resolve = resolver(full(), policy({ forbid: [{ provider: "claude-code" }] }))
    const selection = await resolve({})
    expect(selection.provider).not.toBe("claude-code")
    expect(selection.fallbackNote).toMatch(/Routing chose .* instead of the default claude-code/)
  })

  it("a kind of work with the owner's priorities picks that engine, with its effort", async () => {
    const rules = policy({ priorities: [{ taskKind: "review", prefer: [{ provider: "codex", model: "gpt-6[medium]", effort: "high" }] }] })
    expect(await resolver(full(), rules)({ taskKind: "review" })).toMatchObject({ provider: "codex", model: "gpt-6[high]", effort: "high" })
  })

  it("the Task's own taskKind steers an unnamed child even with an empty policy", async () => {
    const selection = await resolver(full(), policy())({ taskKind: "bulk" })
    expect(selection.provider).toBeTruthy()
    expect(selection.fallbackNote ?? "").toMatch(/Routing chose|^$/)
  })

  it("walks the ranked candidates: one that cannot start is skipped, the next one starts", async () => {
    const catalog = full()
    // Preferred first, but it needs an explicit model and lists none: validation refuses it.
    catalog.providers.unshift(entry("acp:broken", [], { supportsProviderDefault: false, defaultModelId: null, kind: "custom-acp" }))
    const rules = policy({ priorities: [{ taskKind: "implement", prefer: [{ provider: "acp:broken" }, { provider: "codex" }] }] })
    const selection = await resolver(catalog, rules)({ taskKind: "implement" })
    expect(selection.provider).toBe("codex")
    expect(selection.fallbackNote).toMatch(/Skipped acp:broken/)
  })

  it("moves a limited default to the best usable engine, never a fixed list", async () => {
    const catalog = full()
    catalog.providers[0] = { ...catalog.providers[0]!, ...limited }
    const selection = await resolver(catalog, policy())({})
    expect(selection.provider).not.toBe("claude-code")
    expect(selection.fallbackNote).toMatch(/limited until later/)
  })

  it("a named limited provider is refused (never moved) even under a policy", async () => {
    const catalog = full()
    catalog.providers[0] = { ...catalog.providers[0]!, ...limited }
    await expect(resolver(catalog, policy({ forbid: [{ provider: "kimi" }] }))({ explicit: { provider: "claude-code", model: "sonnet" } })).rejects.toThrow(/limited until later/)
  })

  it("onLimit refuse stops at the limited engine the priorities point to", async () => {
    const catalog = full()
    catalog.providers[1] = { ...catalog.providers[1]!, ...limited }
    const rules = policy({ onLimit: "refuse", priorities: [{ taskKind: "review", prefer: [{ provider: "codex" }] }] })
    await expect(resolver(catalog, rules)({ taskKind: "review" })).rejects.toThrow(/not to move the work/)
  })

  it("a model stopped on its own window is refused when named, and skipped when not", async () => {
    const catalog = full()
    catalog.providers[0] = { ...catalog.providers[0]!, models: [{ id: "opus", name: "opus", limited: { until: 9, text: "limited until Friday" } }, { id: "sonnet", name: "sonnet" }, { id: "haiku", name: "haiku" }] }
    await expect(resolver(catalog, null)({ explicit: { provider: "claude-code", model: "opus" } })).rejects.toThrow(/Model opus of claude-code is limited until Friday; other models/)
    const picked = await resolver(catalog, policy({ priorities: [{ taskKind: "design", prefer: [{ provider: "claude-code", model: "opus" }, { provider: "claude-code", model: "sonnet" }] }] }))({ taskKind: "design" })
    expect(picked).toMatchObject({ provider: "claude-code", model: "sonnet" })
  })

  it("lowers an effort deeper than the ceiling and says so", async () => {
    const catalog = full()
    catalog.providers[0] = { ...catalog.providers[0]!, models: [{ id: "sonnet", name: "sonnet", efforts: ["low", "medium", "high", "max"], ultra: "fanout" }] }
    const selection = await resolver(catalog, policy({ ceiling: { maxEffort: "high" } }))({ explicit: { provider: "claude-code", model: "sonnet", effort: "ultra" } })
    expect(selection).toMatchObject({ model: "sonnet", effort: "high" })
    expect(selection.effortNote).toMatch(/ceiling allows effort up to "high"/)
  })

  it("the tier ceiling keeps an unnamed child off the strongest model and refuses a named one", async () => {
    const rules = policy({ ceiling: { maxTier: "standard" } })
    const catalog = full()
    const picked = await resolver(catalog, rules)({ taskKind: "design" })
    expect(picked.model).not.toBe("opus")
    await expect(resolver(catalog, rules)({ explicit: { provider: "claude-code", model: "opus" } })).rejects.toThrow(/"top" tier model and the owner's ceiling is "standard"/)
  })

  it("an agent file's model is a soft preference for a Claude default that names no model", async () => {
    const catalog = full()
    expect(await resolver(catalog, policy())({ preferredModel: "haiku" })).toMatchObject({ provider: "claude-code", model: "haiku" })
    // Not for another default provider, an unlisted model, or `inherit`.
    expect(await resolver(catalog, policy(), { ...settingsDefault, provider: "codex", model: "gpt-6[medium]" })({ preferredModel: "haiku" })).toMatchObject({ provider: "codex" })
    expect((await resolver(catalog, policy())({ preferredModel: "ghost" })).model).toBeUndefined()
    expect((await resolver(catalog, policy())({ preferredModel: "inherit" })).model).toBeUndefined()
  })

  it("requires leaves out engines that cannot do it", async () => {
    const catalog: SubagentCatalog = { providers: [entry("kimi", ["k"]), entry("claude-code", ["sonnet"])] }
    expect(await resolver(catalog, policy())({ requires: ["vision"] })).toMatchObject({ provider: "claude-code" })
  })
})
