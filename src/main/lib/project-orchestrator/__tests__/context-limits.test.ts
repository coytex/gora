import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SubagentCatalogEntry } from "../../../../shared/subagent-selection"

/**
 * "# Agent providers" in the main agent's system prompt follows the providers'
 * usage limits: a limit that starts or lifts is shown at once, not after the
 * cached engine list expires.
 */
const state = vi.hoisted(() => ({ limited: null as { until: number; text: string } | null, catalogCalls: 0, catalogHangs: false }))
vi.mock("../../db", () => ({
  chats: {}, projects: {},
  getDatabase: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: "Demo", path: "" }) }) }) }) }),
}))
vi.mock("../repository", () => ({
  getProjectChat: () => ({ id: "project-chat", projectId: "project", name: "Demo", worktreePath: "" }),
  getTaskByChat: vi.fn(),
  listTasks: () => [],
}))
vi.mock("../execution-view", () => ({ getTaskExecutionViews: (tasks: any[]) => tasks }))
vi.mock("../../provider-credentials", () => ({ getProviderCredentialService: () => ({ revision: 1 }) }))
vi.mock("../../custom-acp-agents", () => ({ listCodingAcpAgents: () => ({ custom: [], local: [] }) }))
vi.mock("../../provider-availability", () => ({
  getProviderAvailability: vi.fn(async () => ({
    providers: {
      "claude-code": { id: "claude-code", available: true, detail: null },
      kimi: { id: "kimi", available: true, detail: null },
    },
  })),
}))
vi.mock("../../usage-limits/runtime", () => ({
  limitedProvidersKey: () => (state.limited ? `claude-code:${state.limited.until}` : ""),
  providerLimit: (id: string) => (id === "claude-code" ? state.limited : null),
}))
vi.mock("../../subagents/catalog", () => ({
  getSubagentCatalog: vi.fn(async () => {
    state.catalogCalls += 1
    if (state.catalogHangs) await new Promise(() => {})
    const entry = (id: string, label: string, extra: Partial<SubagentCatalogEntry> = {}): SubagentCatalogEntry => ({
      id, label, kind: "subscription", codingSubagentSupported: true, configured: true, available: true, detail: null,
      modelSource: "runtime", models: [{ id: `${id}-model`, name: id }], supportsProviderDefault: true, defaultModelId: null,
      allowsCustomModel: false, stale: false, ...extra,
    })
    return { providers: [entry("claude-code", "Claude Code", state.limited ? { limited: state.limited } : {}), entry("kimi", "Kimi")] }
  }),
}))

import { buildOrchestratorContext, buildProjectTurnContext, resetProviderDescriptionCache } from "../context"
import { planAcpContextTurn } from "../../engines/acp/turn-prompt"

const LIMIT = { until: Date.UTC(2026, 10, 10, 17, 0), text: "limited until 10 Nov, 20:00 (Europe/Moscow): usage limit reached" }
const providersSection = async () => (await buildOrchestratorContext("project-chat")).split("\n# Agent providers\n")[1]!.split("\n# Task ledger\n")[0]!

beforeEach(() => {
  state.limited = null
  state.catalogCalls = 0
  state.catalogHangs = false
  resetProviderDescriptionCache()
  vi.useRealTimers()
})

describe("main agent's provider list and usage limits", () => {
  it("shows a provider as limited as soon as its limit starts, and as usable again once it lifts", async () => {
    expect(await providersSection()).toContain("- claude-code (Claude Code, subscription): models: claude-code-model")
    await providersSection()
    expect(state.catalogCalls).toBe(1) // cached while nothing changed

    state.limited = LIMIT
    const limited = await providersSection()
    expect(limited).toContain("- claude-code (Claude Code, subscription): limited until 10 Nov, 20:00 (Europe/Moscow): usage limit reached. Tasks on it are refused until then: use another provider.")
    expect(limited.indexOf("- kimi")).toBeLessThan(limited.indexOf("- claude-code"))
    expect(state.catalogCalls).toBe(2)

    state.limited = null
    expect(await providersSection()).toContain("- claude-code (Claude Code, subscription): models: claude-code-model")
  })

  it("names the limit in the quick list too, when model discovery is slow", async () => {
    await providersSection() // the list cached before the limit
    state.limited = LIMIT
    state.catalogHangs = true
    vi.useFakeTimers()
    const pending = providersSection()
    await vi.advanceTimersByTimeAsync(9_000)
    const names = await pending
    expect(names).toContain("- claude-code (Claude Code): limited until 10 Nov, 20:00 (Europe/Moscow): usage limit reached.")
    expect(names).toContain("- kimi (Kimi CLI): available")
  })
})

describe("a resumed ACP session is told the provider limits", () => {
  it("gets a refresh block naming the limited provider once the limit starts, and again once it lifts", async () => {
    const before = await buildProjectTurnContext("project-chat")
    const first = planAcpContextTurn({ context: before, sessionId: "s1", fresh: true, prior: null })
    // Nothing changed: only the one-line language reminder.
    expect(planAcpContextTurn({ context: before, sessionId: "s1", fresh: false, prior: first.next }).block).not.toContain("Agent providers")

    state.limited = LIMIT
    const limited = await buildProjectTurnContext("project-chat")
    const refresh = planAcpContextTurn({ context: limited, sessionId: "s1", fresh: false, prior: first.next })
    expect(refresh.block).toContain("limited until 10 Nov, 20:00 (Europe/Moscow)")
    expect(refresh.block).toContain("Tasks on it are refused until then")

    state.limited = null
    const lifted = planAcpContextTurn({ context: await buildProjectTurnContext("project-chat"), sessionId: "s1", fresh: false, prior: refresh.next })
    expect(lifted.block).toContain("Agent providers")
    expect(lifted.block).not.toContain("Claude Code, subscription): limited until")
  })
})
