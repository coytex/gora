/**
 * The catalog carries each model's profile and, for a model stopped on its own usage window, that limit
 * (the provider and its other models stay available).
 */
import { describe, expect, it } from "vitest"
import { buildProviderAvailability } from "../../provider-availability"
import { createSubagentCatalog, type SubagentCatalogDependencies } from "../catalog"
import { runMovedOf, toBackgroundRun } from "../background-runs"

const snapshot = buildProviderAvailability({ secrets: { cursorApiKey: "x", codexApiKey: "x" }, claudeCredentialPresent: true })
const OPUS = { until: Date.UTC(2026, 10, 10, 17, 0), text: "limited until 10 Nov, 20:00: usage limit reached" }
const deps = (overrides: Partial<SubagentCatalogDependencies> = {}): SubagentCatalogDependencies => ({
  availability: async () => snapshot, customAgents: () => [], secrets: async () => ({}),
  runtimeModels: async (provider) => ({ models: provider === "claude-code" ? [{ id: "opus", name: "Opus" }, { id: "sonnet", name: "Sonnet" }] : [{ id: "m", name: "M" }], defaultModelId: null }),
  ...overrides,
})

describe("managed catalog: per-model limits and profiles", () => {
  it("marks only the limited model", async () => {
    const catalog = await createSubagentCatalog(deps({ modelLimited: (provider, model) => provider === "claude-code" && model === "opus" ? OPUS : null }))()
    const claude = catalog.providers.find((entry) => entry.id === "claude-code")!
    expect(claude.state).toBe("available")
    expect(claude.limited).toBeUndefined()
    expect(claude.models.find((model) => model.id === "opus")!.limited).toEqual(OPUS)
    expect(claude.models.find((model) => model.id === "sonnet")!.limited).toBeUndefined()
  })

  it("a provider that is limited as a whole does not repeat the limit on its models", async () => {
    const catalog = await createSubagentCatalog(deps({ limited: (provider) => provider === "claude-code" ? OPUS : null, modelLimited: () => OPUS }))()
    expect(catalog.providers.find((entry) => entry.id === "claude-code")!.models.every((model) => model.limited === undefined)).toBe(true)
  })

  it("attaches profiles only when asked to (the owner's overrides win)", async () => {
    const plain = await createSubagentCatalog(deps())()
    expect(plain.providers.find((entry) => entry.id === "claude-code")!.models[0]!.profile).toBeUndefined()
    const profiled = await createSubagentCatalog(deps({ profileOverrides: () => ({ revision: 1, overrides: [{ provider: "claude-code", model: "sonnet", tier: "light" }] }) }))()
    const models = profiled.providers.find((entry) => entry.id === "claude-code")!.models
    expect(models.find((model) => model.id === "opus")!.profile).toMatchObject({ tier: "top" })
    expect(models.find((model) => model.id === "sonnet")!.profile).toMatchObject({ tier: "light" })
  })
})

describe("a run that routing moved", () => {
  it("carries the note on the background run, and none when it ran where it was sent", () => {
    const row = { id: "r", clientMessageId: "c", requestHash: "h", subChatId: "s", chatId: "c", target: "subagent", provider: "kimi", status: "running", ownerEpoch: 1, lastSeq: 0, providerSessionId: null, errorText: null, uncertainty: null, acceptedAt: 1, startedAt: 1, finishedAt: null, createdAt: 1, updatedAt: 1, parentRunId: "p", resolvedModel: null } as never
    expect(runMovedOf({ selection: { fallbackNote: "Claude is limited; moved to Kimi." } })).toBe("Claude is limited; moved to Kimi.")
    expect(toBackgroundRun(row, { selection: { fallbackNote: "moved" } }).moved).toBe("moved")
    expect(toBackgroundRun(row, { selection: {} }).moved).toBeNull()
    expect(runMovedOf(null)).toBeNull()
  })
})
