/** The engine list and the engine check for a provider stopped on its usage limit. */
import { describe, expect, it } from "vitest"
import type { SubagentCatalog, SubagentCatalogEntry } from "../../../../shared/subagent-selection"
import { describeEngineLine, limitedProviderError, presentEngineCatalog, resolveTaskEngine } from "../engine-catalog"

function entry(overrides: Partial<SubagentCatalogEntry> & Pick<SubagentCatalogEntry, "id">): SubagentCatalogEntry {
  return {
    label: overrides.id, codingSubagentSupported: true, configured: true, available: true, detail: null,
    modelSource: "runtime", models: [], supportsProviderDefault: true, defaultModelId: null,
    allowsCustomModel: false, stale: false, ...overrides,
  }
}

const LIMIT = { until: Date.UTC(2026, 10, 10, 17, 0), text: "limited until 10 Nov, 20:00 (Europe/Moscow): usage limit reached" }
const catalog: SubagentCatalog = {
  providers: [
    entry({ id: "claude-code", label: "Claude Code", kind: "subscription", models: [{ id: "sonnet", name: "sonnet", efforts: ["low", "high"] }], limited: LIMIT }),
    entry({ id: "cursor", label: "Cursor", available: false, detail: "Not signed in.", modelSource: "unavailable" }),
    entry({ id: "codex", label: "Codex", kind: "subscription", models: [{ id: "gpt-6-luna[high]", name: "Luna" }], defaultModelId: "gpt-6-luna[high]" }),
    entry({ id: "kimi", label: "Kimi", kind: "subscription", modelSource: "configured", allowsCustomModel: true, models: [{ id: "kimi-code/k3", name: "K3" }] }),
  ],
}

describe("engine catalog: a provider at its usage limit", () => {
  it("is listed after the usable providers, with the limit instead of its models", () => {
    const views = presentEngineCatalog(catalog)
    expect(views.map(view => view.id)).toEqual(["codex", "kimi", "claude-code", "cursor"])
    const claude = views.find(view => view.id === "claude-code")!
    expect(claude).toMatchObject({ available: true, limited: LIMIT.text })
    const line = describeEngineLine(claude)
    expect(line).toBe("- claude-code (Claude Code, subscription): limited until 10 Nov, 20:00 (Europe/Moscow): usage limit reached. Tasks on it are refused until then: use another provider.")
    expect(line).not.toContain("models:")
    expect(describeEngineLine(views[0]!)).toContain("models: gpt-6-luna")
  })

  it("is refused as a task engine, naming the providers that can take the work now", () => {
    const choice = resolveTaskEngine({ provider: "claude-code", model: "sonnet", effort: "high" }, catalog)
    expect(choice.ok).toBe(false)
    const error = (choice as { error: string }).error
    expect(error).toContain("Claude Code (claude-code) is limited until 10 Nov, 20:00 (Europe/Moscow): usage limit reached")
    expect(error).toContain("Available now: codex, kimi.")
    expect(error).not.toContain("cursor")
    expect(resolveTaskEngine({ provider: "codex" }, catalog)).toMatchObject({ ok: true, provider: "codex" })
  })

  it("is not offered as an alternative for another refused provider", () => {
    const unknown = resolveTaskEngine({ provider: "gemini" }, catalog)
    expect((unknown as { error: string }).error).toContain("Valid providers: codex, kimi.")
    const alone = { providers: [catalog.providers[0]!] }
    expect(limitedProviderError(alone.providers[0]!, alone)).toContain("No other provider is available now.")
  })
})
