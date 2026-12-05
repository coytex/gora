/**
 * A provider stopped on its usage limit stays in the managed catalog, marked
 * `limited`, and a Task child is not sent to it.
 */
import { describe, expect, it } from "vitest"
import { buildProviderAvailability } from "../../provider-availability"
import { createSubagentCatalog, type SubagentCatalogDependencies } from "../catalog"
import { createManagedSubagentSelectionResolver } from "../selection"

const snapshot = buildProviderAvailability({
  secrets: { cursorApiKey: "fake-cursor", codexApiKey: "fake-codex" },
  claudeCredentialPresent: true,
})
const LIMIT = { until: Date.UTC(2026, 10, 10, 17, 0), text: "limited until 10 Nov, 20:00 (Europe/Moscow): usage limit reached" }
const dependencies = (overrides: Partial<SubagentCatalogDependencies> = {}): SubagentCatalogDependencies => ({
  availability: async () => snapshot,
  customAgents: () => [],
  secrets: async () => ({}),
  runtimeModels: async () => ({ models: [{ id: "model-a", name: "Model A" }], defaultModelId: "model-a" }),
  limited: provider => provider === "claude-code" ? LIMIT : null,
  ...overrides,
})

describe("managed subagent catalog: providers at their usage limit", () => {
  it("marks the limited provider and leaves the others as they are", async () => {
    const catalog = await createSubagentCatalog(dependencies())()
    const claude = catalog.providers.find(entry => entry.id === "claude-code")!
    expect(claude).toMatchObject({ available: true, limited: LIMIT })
    expect(catalog.providers.find(entry => entry.id === "codex")!.limited).toBeUndefined()
    expect((await createSubagentCatalog(dependencies())({ provider: "claude-code" })).providers[0]!.limited).toEqual(LIMIT)
  })

  it("says for every provider whether it is available, limited until a time, or not configured", async () => {
    const catalog = await createSubagentCatalog(dependencies({ usedPercent: provider => provider === "codex" ? 42.4 : null }))()
    const byId = (id: string) => catalog.providers.find(entry => entry.id === id)!
    expect(byId("claude-code")).toMatchObject({ state: "limited", status: LIMIT.text })
    expect(byId("codex")).toMatchObject({ state: "available", status: "available (42% of its tightest usage window used)", usedPercent: 42.4 })
    expect(byId("kimi")).toMatchObject({ state: "not-configured" })
    expect(byId("kimi")!.status).toMatch(/^not configured/)
  })

  it("an advisory window reading stays available but says so", async () => {
    const catalog = await createSubagentCatalog(dependencies({ limited: provider => provider === "claude-code" ? { ...LIMIT, advisory: true } : null }))()
    expect(catalog.providers.find(entry => entry.id === "claude-code")).toMatchObject({ state: "available", status: expect.stringContaining("no run has failed on it yet") })
  })

  it("has no mark without a limits source or once the limit lifted", async () => {
    const lifted = await createSubagentCatalog(dependencies({ limited: () => null }))()
    expect(lifted.providers.every(entry => entry.limited === undefined)).toBe(true)
    const none = await createSubagentCatalog(dependencies({ limited: undefined }))()
    expect(none.providers.every(entry => entry.limited === undefined)).toBe(true)
  })

  it("refuses a Task child on the limited provider and says until when", async () => {
    const catalog = createSubagentCatalog(dependencies())
    const resolve = createManagedSubagentSelectionResolver({ defaults: () => null, profileKey: () => "local", catalog })
    await expect(resolve({ explicit: { provider: "claude-code" } })).rejects.toThrow(/Claude Code \(claude-code\) is limited until 10 Nov, 20:00 \(Europe\/Moscow\).*another provider/)
    await expect(resolve({ explicit: { provider: "claude-code" } })).rejects.toThrow(/Usable now: .*codex \(Codex: available\)/)
    await expect(resolve({ explicit: { provider: "codex" } })).resolves.toMatchObject({ provider: "codex", model: "model-a" })
  })

  it("moves a Task whose provider came from a default to the next usable one, and says so", async () => {
    const catalog = createSubagentCatalog(dependencies())
    const resolve = createManagedSubagentSelectionResolver({ defaults: () => ({ provider: "claude-code", model: "model-a", revision: 1, updatedAt: 1 }), profileKey: () => "local", catalog })
    const moved = await resolve({ parent: { provider: "claude-code", model: "model-a" } })
    expect(moved).toMatchObject({ provider: "codex", model: "model-a" })
    expect(moved.fallbackNote).toMatch(/Claude Code \(claude-code\) is limited until 10 Nov.*replaced by/)
    // A level asked for the limited default's model is dropped rather than refused.
    await expect(resolve({ explicit: { effort: "high" } })).resolves.toMatchObject({ fallbackNote: expect.any(String) })
  })
})
