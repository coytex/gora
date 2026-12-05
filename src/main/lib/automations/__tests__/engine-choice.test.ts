import { describe, expect, it } from "vitest"
import type { SubagentCatalog, SubagentCatalogEntry } from "../../../../shared/subagent-selection"
import { chooseAutomationEngine } from "../engine-choice"

const entry = (id: string, extra: Partial<SubagentCatalogEntry> = {}): SubagentCatalogEntry => ({
  id, label: id, codingSubagentSupported: true, available: true, configured: true, models: [], ...extra,
} as SubagentCatalogEntry)
const limited = { limited: { until: null, text: "limited until 20:00: usage limit reached" } }
const none = { provider: null, model: null, effort: null }

describe("the engine of an automation run (limit-aware)", () => {
  it("uses the picked engine, else the settings default, else Claude Code", () => {
    const catalog: SubagentCatalog = { providers: [entry("claude-code"), entry("kimi"), entry("codex")] }
    expect(chooseAutomationEngine({ provider: "kimi", model: null, effort: null }, catalog)).toMatchObject({ provider: "kimi", movedFrom: null })
    expect(chooseAutomationEngine(none, catalog, { provider: "codex", model: null, effort: null })).toMatchObject({ provider: "codex", movedFrom: null })
    expect(chooseAutomationEngine(none, catalog)).toMatchObject({ provider: "claude-code", movedFrom: null })
  })

  it("moves a defaulted engine to the next usable one when it is stopped on its limit", () => {
    const catalog: SubagentCatalog = { providers: [entry("claude-code", limited), entry("codex"), entry("kimi")] }
    // The ranking with no kind of work: Kimi before Codex.
    const moved = chooseAutomationEngine(none, catalog)
    expect(moved).toMatchObject({ provider: "kimi", model: null, effort: null, movedFrom: "claude-code" })
    expect(moved.note).toContain("limited until 20:00")
  })

  it("refuses an engine the owner picked when it cannot take work, with the usable ones; never moves it silently", () => {
    const offline: SubagentCatalog = { providers: [entry("claude-code"), entry("kimi", { available: false })] }
    expect(() => chooseAutomationEngine({ provider: "kimi", model: "k3", effort: "high" }, offline)).toThrowError(/Nothing was started.*Usable now: claude-code/)
    const catalog: SubagentCatalog = { providers: [entry("claude-code", limited), entry("kimi")] }
    expect(() => chooseAutomationEngine({ provider: "claude-code", model: null, effort: null }, catalog)).toThrowError(/limited until 20:00.*Usable now: kimi/)
  })

  it("refuses a picked model or level the engine no longer has, instead of dropping it", () => {
    const catalog: SubagentCatalog = { providers: [entry("kimi", { models: [{ id: "k3", name: "k3" }], supportsProviderDefault: true, defaultModelId: "k3" })] }
    expect(() => chooseAutomationEngine({ provider: "kimi", model: "gone", effort: null }, catalog)).toThrowError(/gone/)
  })

  it("applies the owner's routing rules to a defaulted engine, and only warns for a picked one", () => {
    const catalog: SubagentCatalog = { providers: [entry("claude-code"), entry("kimi"), entry("codex")] }
    const policy = { revision: 1, updatedAt: 0, allow: null, forbid: [{ provider: "claude-code" }], priorities: [], onLimit: "next-priority" as const, ceiling: {}, subagentTypes: {}, revisionKey: "1:0" }
    expect(chooseAutomationEngine(none, catalog, null, { policy })).toMatchObject({ provider: "kimi", movedFrom: "claude-code" })
    const picked = chooseAutomationEngine({ provider: "claude-code", model: null, effort: null }, catalog, null, { policy })
    expect(picked).toMatchObject({ provider: "claude-code", movedFrom: null })
    expect(picked.note).toMatch(/forbidden list.*you chose it yourself/)
  })

  it("starts on an engine whose window only reads as used up (no run failed on it)", () => {
    const catalog: SubagentCatalog = { providers: [entry("claude-code", { limited: { until: null, text: "limited", advisory: true } }), entry("kimi")] }
    expect(chooseAutomationEngine(none, catalog)).toMatchObject({ provider: "claude-code", movedFrom: null })
  })

  it("never moves a project run to an API agent, and says so when nothing is left", () => {
    const catalog: SubagentCatalog = { providers: [entry("claude-code", limited), entry("openai:local")] }
    expect(() => chooseAutomationEngine(none, catalog)).toThrowError(/Nothing was started/)
    expect(() => chooseAutomationEngine({ provider: "ghost", model: null, effort: null }, { providers: [] })).toThrowError(/not in the catalog.*No other provider is usable/)
  })
})
