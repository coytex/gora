import { describe, expect, it } from "vitest"
import { createManagedSubagentSelectionResolver, type ManagedSubagentSelectionDependencies } from "../selection"
import { emptyRoutingPolicy } from "../../../../shared/subagent-routing"
import type { SubagentCatalog, SubagentCatalogEntry, SubagentDefaultPolicy } from "../../../../shared/subagent-selection"

// The incident: a Claude task chat spawned four Task helpers; the saved subagent default was the one local Qwen, so all four
// ran on it, queued on its single slot and died when its container was recreated.
const QWEN = "openai:e75c94c2-58a2-4acc-b0ea-8f190a1aa41c"
const entry = (id: string, models: string[], extra: Partial<SubagentCatalogEntry> = {}): SubagentCatalogEntry => ({
  id, label: id, codingSubagentSupported: true, available: true, configured: true, detail: null, modelSource: "runtime",
  models: models.map(name => ({ id: name, name })), supportsProviderDefault: true, defaultModelId: models[0] ?? null,
  allowsCustomModel: false, stale: false, kind: "subscription", ...extra,
})
const efforts = ["low", "medium", "high"]
const catalog = (claude: Partial<SubagentCatalogEntry> = {}): SubagentCatalog => ({
  providers: [
    { ...entry("claude-code", ["opus", "sonnet", "haiku"], { defaultModelId: null, ...claude }), models: ["opus", "sonnet", "haiku"].map(id => ({ id, name: id, efforts })) },
    entry("acp:plain", [], { kind: "custom-acp", codingSubagentSupported: false }),
    entry(QWEN, ["qwen3-5-35b"], { kind: "api-agent", modelSource: "configured" }),
    entry("acp:local-dead", ["dead-model"], { kind: "local" }),
  ],
})
const qwenDefault: SubagentDefaultPolicy = { provider: QWEN, model: null, revision: 4, updatedAt: 1 }
const { version: _v, ...emptyRules } = emptyRoutingPolicy()
const rules = { ...emptyRules, revisionKey: "1:0" }

function resolver(cat: SubagentCatalog, defaults: SubagentDefaultPolicy | null, extra: Partial<ManagedSubagentSelectionDependencies> = {}) {
  return createManagedSubagentSelectionResolver({
    defaults: () => defaults, profileKey: () => "p",
    catalog: async input => input.provider ? { providers: cat.providers.filter(item => item.id === input.provider) } : cat,
    routing: () => ({ policy: rules, overrides: null }),
    ...extra,
  })
}
const parent = { provider: "claude-code", model: "sonnet", effort: "high" }

describe("a helper follows its parent's engine", () => {
  it("a Claude parent's helper runs on Claude/Sonnet/high although the Settings default is the local Qwen", async () => {
    const selection = await resolver(catalog(), qwenDefault)({ inheritParent: true, parent })
    expect(selection).toMatchObject({ provider: "claude-code", model: "sonnet", effort: "high" })
    expect(selection.fallbackNote).toBeUndefined()
  })

  it("the same for a Task with a taskKind the local model scores well on (the gate keeps the parent's engine first)", async () => {
    const selection = await resolver(catalog(), qwenDefault)({ inheritParent: true, parent, taskKind: "docs" })
    expect(selection).toMatchObject({ provider: "claude-code", model: "sonnet", effort: "high" })
  })

  it("an explicit model of the Task still wins, and so does an explicit provider", async () => {
    const resolve = resolver(catalog(), qwenDefault)
    expect(await resolve({ inheritParent: true, parent, explicit: { model: "haiku" } })).toMatchObject({ provider: "claude-code", model: "haiku" })
    expect(await resolve({ inheritParent: true, parent, explicit: { provider: QWEN, model: "qwen3-5-35b" } })).toMatchObject({ provider: QWEN, model: "qwen3-5-35b" })
    expect(await resolve({ inheritParent: true, parent, explicit: { effort: "low" } })).toMatchObject({ provider: "claude-code", effort: "low" })
  })

  it("a task switched to another model (the owner said «use Claude») hands that model to helpers spawned after it", async () => {
    const resolve = resolver(catalog(), qwenDefault)
    expect(await resolve({ inheritParent: true, parent: { provider: "claude-code", model: "opus" } })).toMatchObject({ provider: "claude-code", model: "opus" })
  })

  it("the Settings default applies only when the parent has no usable engine, and the helper is told why", async () => {
    const limited = catalog({ limited: { until: 9, text: "limited until later" } })
    const selection = await resolver(limited, qwenDefault)({ inheritParent: true, parent })
    expect(selection.provider).toBe(QWEN)
    expect(selection.fallbackNote).toMatch(/not on your own engine claude-code\/sonnet/)
  })

  it("a parent engine that cannot be a helper (an API chat) leaves the Settings default in charge, without a moved note", async () => {
    const selection = await resolver(catalog(), qwenDefault)({ inheritParent: true, parent: { provider: "acp:plain", model: "x" } })
    expect(selection.provider).toBe(QWEN)
    expect(selection.fallbackNote).toBeUndefined()
  })

  it("the Hub's own turn is unchanged: the saved default outranks the parent", async () => {
    expect((await resolver(catalog(), qwenDefault)({ parent })).provider).toBe(QWEN)
  })
})

describe("a provider whose health probe fails is never used", () => {
  const dead = (provider: string) => Promise.resolve(provider === QWEN ? "172.21.0.1:20999 did not answer (ECONNREFUSED); the model's container may be stopped or removed" : null)

  it("a dead default is skipped for the next usable engine, and the note says why", async () => {
    const selection = await resolver(catalog(), qwenDefault, { health: dead })({})
    expect(selection.provider).not.toBe(QWEN)
    expect(selection.fallbackNote).toMatch(/not answering.*ECONNREFUSED/)
  })

  it("a dead provider named by the Task is refused with the reason, nothing started", async () => {
    await expect(resolver(catalog(), qwenDefault, { health: dead })({ explicit: { provider: QWEN, model: "qwen3-5-35b" } })).rejects.toThrow(/not answering: .*ECONNREFUSED/)
    await expect(resolver(catalog(), qwenDefault, { health: dead })({ explicit: { provider: QWEN, model: "qwen3-5-35b" }, taskKind: "docs" })).rejects.toThrow(/not answering: .*ECONNREFUSED/)
  })

  it("a dead parent engine is not inherited", async () => {
    const cat = catalog()
    const selection = await resolver(cat, { provider: "claude-code", model: null, revision: 1, updatedAt: 1 }, { health: p => Promise.resolve(p === "acp:local-dead" ? "gone" : null) })({ inheritParent: true, parent: { provider: "acp:local-dead", model: "dead-model" } })
    expect(selection.provider).toBe("claude-code")
    expect(selection.fallbackNote).toMatch(/not answering \(gone\)/)
  })
})

describe("review fixes", () => {
  it("an agent file's cheaper model still applies to an inherited Claude parent, and the parent's level does not", async () => {
    const selection = await resolver(catalog(), qwenDefault)({ inheritParent: true, parent: { provider: "claude-code", model: "opus", effort: "high" }, preferredModel: "haiku" })
    expect(selection).toMatchObject({ provider: "claude-code", model: "haiku" })
    expect(selection.effort).toBeUndefined()
  })

  it("an engine whose usage window is used up is not inherited even when the catalog lists it as usable", async () => {
    const selection = await resolver(catalog(), qwenDefault, { pressure: async p => p === "claude-code" ? "usage limit reached" : null })({ inheritParent: true, parent })
    expect(selection.provider).toBe(QWEN)
    expect(selection.fallbackNote).toMatch(/not on your own engine claude-code\/sonnet, because usage limit reached/i)
  })

  it("the parent-skip reason is in the note when a taskKind sends the choice through the gate", async () => {
    const limited = catalog({ limited: { until: 9, text: "limited until later" } })
    const selection = await resolver(limited, qwenDefault)({ inheritParent: true, parent, taskKind: "docs" })
    expect(selection.provider).toBe(QWEN)
    expect(selection.fallbackNote).toMatch(/not on your own engine claude-code\/sonnet, because/i)
  })
})
