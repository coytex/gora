import { describe, expect, it } from "vitest"
import { createManagedSubagentSelectionResolver } from "../selection"
import type { SubagentCatalogEntry, SubagentDefaultPolicy } from "../../../../shared/subagent-selection"

const policy: SubagentDefaultPolicy = { provider: "codex", model: "codex/account/high", revision: 3, updatedAt: 1 }
const entry = (id: string, models: string[], extra: Partial<SubagentCatalogEntry> = {}): SubagentCatalogEntry => ({
  id, label: id, codingSubagentSupported: true, available: true, configured: true, detail: null,
  modelSource: "runtime", models: models.map(id => ({ id, name: id })), supportsProviderDefault: true,
  defaultModelId: models[0] ?? null, allowsCustomModel: false, stale: false, ...extra,
})
const resolver = (overrides: Record<string, unknown> = {}) => createManagedSubagentSelectionResolver({
  defaults: () => policy,
  profileKey: () => "server/profile",
  catalog: async ({ provider }: { provider?: string }) => ({ providers: [entry(provider ?? "codex", !provider || provider === "codex" ? ["codex/account/high"] : ["exact[]"])] }),
  ...overrides,
})

describe("managed subagent validated runtime selection", () => {
  it("loads the current profile policy at each child admission", async () => {
    let current = policy
    const resolve = resolver({ defaults: () => current,
      catalog: async () => ({ providers: [entry("codex", ["codex/account/high", "next/model"])] }),
    })
    expect(await resolve({ parent: { provider: "cursor", model: "parent[]" } })).toMatchObject({ provider: "codex", model: "codex/account/high", source: "profile", policyRevision: 3 })
    current = { ...policy, model: "next/model", revision: 4 }
    expect(await resolve({})).toMatchObject({ model: "next/model", policyRevision: 4 })
  })

  it("rejects unavailable saved or explicit choices without selecting another provider", async () => {
    const resolve = resolver({ catalog: async ({ provider }: { provider?: string }) => ({ providers: [entry(provider ?? "codex", [], { available: false, detail: "Unavailable" })] }) })
    await expect(resolve({ parent: { provider: "cursor", model: "parent[]" } })).rejects.toThrow(/unavailable/i)
    await expect(resolve({ explicit: { provider: "cursor", model: "exact[]" } })).rejects.toThrow(/unavailable/i)
  })

  it("does not carry a foreign model when only provider is overridden", async () => {
    expect(await resolver()({ explicit: { provider: "cursor" } })).toMatchObject({ provider: "cursor", model: "exact[]", source: "explicit", modelSource: "provider-default" })
  })

  it("checks a Task effort against the chosen model and puts a Codex level into its id", async () => {
    const catalog = async ({ provider }: { provider?: string }) => ({ providers: [
      provider === "codex"
        ? entry("codex", ["gpt-6-luna[medium]", "gpt-6-luna[high]", "gpt-6-luna[ultra]"])
        : provider === "claude-code"
          ? { ...entry("claude-code", []), models: [{ id: "opus", name: "opus", efforts: ["low", "medium", "high", "xhigh", "max"], ultra: "fanout" as const }], defaultModelId: null }
          : entry(provider!, ["m"], { modelSource: "configured", allowsCustomModel: true }),
    ] })
    const resolve = resolver({ catalog })
    expect(await resolve({ explicit: { provider: "codex", model: "gpt-6-luna[medium]", effort: "high" } })).toMatchObject({ model: "gpt-6-luna[high]", effort: "high" })
    expect(await resolve({ explicit: { provider: "codex", model: "gpt-6-luna[medium]", effort: "ultra" } })).toMatchObject({ model: "gpt-6-luna[ultra]", effort: "ultra" })
    expect(await resolve({ explicit: { provider: "claude-code", model: "opus", effort: "xhigh" } })).toMatchObject({ model: "opus", effort: "xhigh" })
    expect(await resolve({ explicit: { provider: "claude-code", model: "opus", effort: "ultra" } })).toMatchObject({ effort: "ultra" })
    await expect(resolve({ explicit: { provider: "claude-code", model: "opus", effort: "turbo" } })).rejects.toThrow(/Valid: low, medium, high, xhigh, max/)
    await expect(resolve({ explicit: { provider: "acp:custom", model: "m", effort: "high" } })).rejects.toThrow(/takes no effort level/)
    await expect(resolve({ explicit: { provider: "acp:custom", model: "m", effort: "ultra" } })).rejects.toThrow(/has no ultra mode/)
    // No effort: the selection is unchanged.
    expect(await resolve({ explicit: { provider: "claude-code", model: "opus" } })).not.toHaveProperty("effort")
  })

  it("Kimi child: a [level] suffix becomes the effort, and an effort without a model goes by its default model", async () => {
    const kimi: SubagentCatalogEntry = {
      ...entry("kimi", [], { modelSource: "configured", allowsCustomModel: true }), defaultModelId: null, ownDefaultModelId: "kimi-code/k3",
      models: [{ id: "kimi-code/k3", name: "K3", efforts: ["low", "high", "max"], ultra: "fanout" }, { id: "kimi-code/plain", name: "Plain" }],
    }
    const resolve = resolver({ catalog: async () => ({ providers: [kimi] }) })
    // Was: "kimi-code/k3[high]" went to Kimi as the model name.
    expect(await resolve({ explicit: { provider: "kimi", model: "kimi-code/k3[high]" } })).toMatchObject({ model: "kimi-code/k3", effort: "high" })
    await expect(resolve({ explicit: { provider: "kimi", model: "kimi-code/plain[high]" } })).rejects.toThrow(/Unknown model/)
    // An id the catalog does not know (the agent's own) is left exactly as named.
    const custom = await resolve({ explicit: { provider: "kimi", model: "my-own[high]" } })
    expect(custom).toMatchObject({ model: "my-own[high]" })
    expect(custom).not.toHaveProperty("effort")
    // Was: "Kimi takes no effort level. Omit effort."
    const unnamed = await resolve({ explicit: { provider: "kimi", effort: "max" } })
    expect(unnamed).toMatchObject({ provider: "kimi", effort: "max" })
    expect(unnamed.model).toBeUndefined()
    await expect(resolve({ explicit: { provider: "kimi", effort: "xhigh" } })).rejects.toThrow(/Valid: low, high, max/)
    expect(await resolve({ explicit: { provider: "kimi", model: "kimi-code/k3", effort: "ultra:low" } })).toMatchObject({ model: "kimi-code/k3", effort: "ultra:low" })
  })

  it("rejects a model missing from a definitive catalog and does not pick its first row", async () => {
    await expect(resolver()({ explicit: { provider: "codex", model: "nonexistent" } })).rejects.toThrow(/model|catalog/i)
  })

  it("passes configured ACP IDs with the catalog limitation recorded", async () => {
    const resolve = resolver({ catalog: async () => ({ providers: [entry("acp:custom", [], { modelSource: "configured", allowsCustomModel: true })] }) })
    expect(await resolve({ explicit: { provider: "acp:custom", model: "opaque/model[x=y]" } })).toMatchObject({ provider: "acp:custom", model: "opaque/model[x=y]", catalog: { source: "configured", stale: false } })
  })

  it("rejects mismatched legacy profile snapshots before using any old selection", async () => {
    const resolve = resolver({ defaults: () => null })
    await expect(resolve({ legacySnapshot: { profileKey: "other/profile", provider: "cursor", model: "exact[]" }, parent: { provider: "codex", model: "parent" } }))
      .rejects.toThrow(/profile/i)
  })

  it("does not let an unrelated old snapshot block an authoritative profile or explicit choice", async () => {
    expect(await resolver()({ legacySnapshot: { profileKey: "other/profile", provider: "cursor", model: "old" } })).toMatchObject({ provider: "codex", source: "profile" })
    const resolve = resolver({ defaults: () => null })
    expect(await resolve({ explicit: { provider: "cursor", model: "exact[]" }, legacySnapshot: { profileKey: "other/profile", provider: "cursor", model: "old" } })).toMatchObject({ provider: "cursor", source: "explicit" })
  })

  it("checks cancellation after asynchronous discovery before returning a launchable selection", async () => {
    const controller = new AbortController()
    const resolve = resolver({ catalog: async () => { controller.abort(); return { providers: [entry("codex", ["codex/account/high"])] } } })
    await expect(resolve({ signal: controller.signal })).rejects.toThrow()
  })

  it("rejects unsupported compatible chat and stale catalog validation", async () => {
    const unsupported = resolver({ catalog: async () => ({ providers: [entry("openai:chat", [], { codingSubagentSupported: false, modelSource: "unsupported" })] }) })
    await expect(unsupported({ explicit: { provider: "openai:chat", model: "chat" } })).rejects.toThrow(/support|coding/i)
    // A stale catalog cannot judge a model: the choice goes ahead unchecked and says so (a project task does the same).
    const stale = resolver({ catalog: async () => ({ providers: [entry("codex", ["codex/account/high"], { stale: true })] }) })
    expect(await stale({})).toMatchObject({ provider: "codex", model: "codex/account/high", catalog: { stale: true } })
    expect(await stale({ explicit: { provider: "codex", model: "newer/model" } })).toMatchObject({ model: "newer/model", catalog: { stale: true } })
  })

  it("retains a supported current-model marker when discovery cannot name the current default", async () => {
    const resolve = resolver({ catalog: async () => ({ providers: [entry("claude-code", ["sonnet"], { defaultModelId: null })] }) })
    expect(await resolve({ explicit: { provider: "claude-code" } })).toMatchObject({ provider: "claude-code", model: undefined, modelSource: "provider-default" })
  })

  it("does not execute a claimed current default that is missing from a definitive catalog", async () => {
    const resolve = resolver({ catalog: async () => ({ providers: [entry("codex", ["available/model"], { defaultModelId: "removed/model" })] }) })
    await expect(resolve({ explicit: { provider: "codex", model: null } })).rejects.toThrow(/default|catalog/i)
  })
})
