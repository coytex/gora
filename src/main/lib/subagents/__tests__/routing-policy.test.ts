import { describe, expect, it } from "vitest"
import { annotateCatalog, applyEffortCeiling, checkPolicy, selectSubagent, type SelectSubagentInput } from "../routing-policy"
import { emptyRoutingPolicy, mergeRoutingPolicy, type EffectiveRoutingPolicy, type ProjectRoutingOverride } from "../../../../shared/subagent-routing"
import { resolveProfile } from "../../../../shared/model-profiles"
import type { SubagentCatalog, SubagentCatalogEntry } from "../../../../shared/subagent-selection"

const entry = (id: string, models: string[], extra: Partial<SubagentCatalogEntry> = {}): SubagentCatalogEntry => ({
  id, label: id, codingSubagentSupported: true, configured: true, available: true, detail: null,
  modelSource: "runtime", models: models.map((name) => ({ id: name, name })), supportsProviderDefault: true,
  defaultModelId: models[0] ?? null, allowsCustomModel: false, stale: false, state: "available", ...extra,
})
const catalog = (): SubagentCatalog => ({
  providers: [
    entry("claude-code", ["opus", "sonnet", "haiku"], { kind: "subscription", usedPercent: 20 }),
    entry("codex", ["gpt-6[medium]", "gpt-6[high]"], { kind: "subscription", usedPercent: 40 }),
    entry("kimi", ["kimi-code/k3"], { kind: "subscription", usedPercent: 10 }),
    entry("acp:local-abc", ["qwen-local"], { kind: "local" }),
  ],
})
const policy = (patch: Partial<EffectiveRoutingPolicy> = {}): EffectiveRoutingPolicy => {
  const { version: _v, ...base } = emptyRoutingPolicy()
  return { ...base, revisionKey: "1:0", ...patch }
}
const run = (patch: Partial<SelectSubagentInput> = {}) => selectSubagent({ catalog: catalog(), policy: null, includeApiAgents: true, ...patch })
const ids = (input: Partial<SelectSubagentInput> = {}) => run(input).ordered.map((candidate) => candidate.label)

describe("selectSubagent ranking", () => {
  it("is deterministic and explains the leader", () => {
    const a = run({ taskKind: "implement" })
    const b = run({ taskKind: "implement" })
    expect(a.ordered.map((c) => c.label)).toEqual(b.ordered.map((c) => c.label))
    expect(a.rationale[0]).toMatch(/leads for implement/)
  })

  it("scores strengths and weaknesses of the profile by task kind", () => {
    expect(ids({ taskKind: "bulk" })[0]).toMatch(/haiku|acp:local|kimi/)
    // A local model is weak at review, never first for it.
    expect(ids({ taskKind: "review" })[0]).not.toMatch(/acp:local/)
    expect(ids({ taskKind: "design" })[0]).toBe("claude-code/opus")
  })

  it("penalises a busy local slot but does not forbid it", () => {
    const score = (busy: boolean) => run({ taskKind: "bulk", busy: (provider) => busy && provider === "acp:local-abc" }).ordered.find((c) => c.provider === "acp:local-abc")!
    expect(score(true).score).toBe(score(false).score - 25)
    expect(score(true).reasons).toContain("its single local slot is busy")
  })

  it("prefers less used engines (headroom)", () => {
    const crowded: SubagentCatalog = { providers: [entry("kimi", ["k"], { usedPercent: 95 }), entry("cursor", ["c"], { usedPercent: 5 })] }
    const result = run({ catalog: crowded, taskKind: "unknown-kind" })
    expect(result.ordered[0]!.provider).toBe("cursor")
  })

  it("puts the Settings default first when no kind is named, and only a soft bonus when one is", () => {
    const withDefault = { defaults: [{ provider: "kimi", model: null, source: "the Settings default" }] }
    expect(ids(withDefault)[0]).toBe("kimi/kimi-code/k3")
    expect(ids({ ...withDefault, taskKind: "design" })[0]).toBe("claude-code/opus")
  })

  it("keeps the owner's exact default model id (a Codex id with its level)", () => {
    const result = run({ defaults: [{ provider: "codex", model: "gpt-6[high]", source: "default" }] })
    expect(result.ordered[0]).toMatchObject({ provider: "codex", model: "gpt-6[high]" })
  })

  it("lists one candidate per base model for ids that carry a level", () => {
    expect(run().ordered.filter((c) => c.provider === "codex")).toHaveLength(1)
  })
})

describe("selectSubagent policy", () => {
  it("forbid always wins, over priorities and defaults", () => {
    const rules = policy({ forbid: [{ provider: "claude-code", model: "opus" }], priorities: [{ taskKind: "design", prefer: [{ provider: "claude-code", model: "opus" }] }] })
    const result = run({ policy: rules, taskKind: "design", defaults: [{ provider: "claude-code", model: "opus", source: "default" }] })
    expect(result.ordered.map((c) => c.label)).not.toContain("claude-code/opus")
    expect(result.excluded.find((item) => item.code === "forbidden")?.reason).toMatch(/forbidden list/)
  })

  it("allow is a whitelist", () => {
    const result = run({ policy: policy({ allow: [{ provider: "kimi" }] }) })
    expect(new Set(result.ordered.map((c) => c.provider))).toEqual(new Set(["kimi"]))
    expect(result.excluded.some((item) => item.code === "not-allowed")).toBe(true)
  })

  it("priorities lead in order; strict drops everything else", () => {
    const prefer = [{ provider: "kimi" }, { provider: "codex" }]
    expect(ids({ policy: policy({ priorities: [{ taskKind: "review", prefer }] }), taskKind: "review" }).slice(0, 2)).toEqual(["kimi/kimi-code/k3", "codex/gpt-6[medium]"])
    const strict = run({ policy: policy({ priorities: [{ taskKind: "review", prefer, strict: true }] }), taskKind: "review" })
    expect(new Set(strict.ordered.map((c) => c.provider))).toEqual(new Set(["kimi", "codex"]))
    // Another kind is not affected by it.
    expect(run({ policy: policy({ priorities: [{ taskKind: "review", prefer, strict: true }] }), taskKind: "design" }).ordered.length).toBeGreaterThan(2)
  })

  it("a priority carries its own effort", () => {
    const result = run({ policy: policy({ priorities: [{ taskKind: "debug", prefer: [{ provider: "claude-code", model: "sonnet", effort: "high" }] }] }), taskKind: "debug" })
    expect(result.ordered[0]).toMatchObject({ label: "claude-code/sonnet", effort: "high" })
  })

  it("the tier ceiling removes models above it", () => {
    const result = run({ policy: policy({ ceiling: { maxTier: "standard" } }) })
    expect(result.ordered.map((c) => c.label)).not.toContain("claude-code/opus")
    expect(result.ordered.map((c) => c.label)).toContain("claude-code/sonnet")
    // codex is a top-tier engine in the built-in table.
    expect(result.ordered.some((c) => c.provider === "codex")).toBe(false)
    expect(result.excluded.some((item) => item.code === "tier")).toBe(true)
  })

  it("refuses a named engine the policy forbids, with the allowed alternatives, and never moves it", () => {
    const result = run({ policy: policy({ forbid: [{ provider: "claude-code", model: "opus" }] }), explicit: { provider: "claude-code", model: "opus" } })
    expect(result.ordered).toEqual([])
    expect(result.refusal).toMatch(/Refused by the owner's routing policy/)
    expect(result.refusal).toMatch(/Allowed now: .*claude-code\/sonnet/)
  })

  it("refuses a named model above the ceiling", () => {
    const result = run({ policy: policy({ ceiling: { maxTier: "standard" } }), explicit: { provider: "claude-code", model: "opus" } })
    expect(result.refusal).toMatch(/"top" tier model and the owner's ceiling is "standard"/)
  })

  it("lets a named allowed engine through untouched, even when priorities prefer another", () => {
    const result = run({ policy: policy({ priorities: [{ taskKind: "review", prefer: [{ provider: "kimi" }] }] }), taskKind: "review", explicit: { provider: "codex", model: "gpt-6[high]" } })
    expect(result.ordered).toHaveLength(1)
    expect(result.ordered[0]).toMatchObject({ provider: "codex", model: "gpt-6[high]" })
  })

  it("an owner's own action bypasses the policy with a warning", () => {
    const result = run({ policy: policy({ forbid: [{ provider: "claude-code", model: "opus" }] }), explicit: { provider: "claude-code", model: "opus" }, origin: "owner" })
    expect(result.refusal).toBeUndefined()
    expect(result.ordered[0]!.label).toBe("claude-code/opus")
    expect(result.warnings[0]).toMatch(/forbidden list.*you chose it yourself/)
  })

  it("onLimit refuse and ask stop at the engine the owner's rules point to; next-priority moves on", () => {
    const limited: SubagentCatalog = { providers: [entry("kimi", ["k"], { state: "limited", limited: { until: 1, text: "limited until later" }, status: "limited" }), entry("codex", ["gpt-6[medium]"])] }
    const priorities = [{ taskKind: "review", prefer: [{ provider: "kimi" }] }]
    expect(run({ catalog: limited, policy: policy({ priorities }), taskKind: "review" }).ordered[0]!.provider).toBe("codex")
    expect(run({ catalog: limited, policy: policy({ priorities, onLimit: "refuse" }), taskKind: "review" }).refusal).toMatch(/not to move the work/)
    expect(run({ catalog: limited, policy: policy({ priorities, onLimit: "ask" }), taskKind: "review" }).refusal).toMatch(/ask the owner/)
    // Nothing points at the limited engine: no refusal.
    expect(run({ catalog: limited, policy: policy({ onLimit: "refuse" }), taskKind: "review" }).refusal).toBeUndefined()
  })

  it("a model stopped on its own window leaves the provider's other models usable", () => {
    const scoped: SubagentCatalog = { providers: [{ ...entry("claude-code", ["opus", "sonnet"]), models: [{ id: "opus", name: "opus", limited: { until: 9, text: "limited until Fri" } }, { id: "sonnet", name: "sonnet" }] }] }
    const result = run({ catalog: scoped, taskKind: "design" })
    expect(result.ordered.map((c) => c.label)).toEqual(["claude-code/sonnet"])
    expect(result.excluded[0]).toMatchObject({ code: "limit", model: "opus" })
  })

  it("requires leaves out engines that cannot do it, and a failed tool test is never a candidate", () => {
    const cat: SubagentCatalog = { providers: [{ ...entry("openai:x", ["weak"], { kind: "api-agent" }), models: [{ id: "weak", name: "weak", toolCalls: "fails" }] }, entry("kimi", ["k"])] }
    expect(run({ catalog: cat }).ordered.map((c) => c.provider)).toEqual(["kimi"])
    expect(run({ catalog: cat, requires: ["vision"] }).ordered).toEqual([])
    const withVision = run({ requires: ["vision"] }).ordered
    expect(withVision.length).toBeGreaterThan(0)
    expect(withVision.every((c) => c.profile.vision)).toBe(true)
  })

  it("API agents are left out when the caller does not take them", () => {
    const cat: SubagentCatalog = { providers: [entry("openai:x", ["m"], { kind: "api-agent" }), entry("kimi", ["k"])] }
    expect(run({ catalog: cat, includeApiAgents: false }).ordered.map((c) => c.provider)).toEqual(["kimi"])
  })

  it("maps a subagent_type to a kind through the owner's table", () => {
    const rules = policy({ subagentTypes: { reviewer: "review" }, priorities: [{ taskKind: "review", prefer: [{ provider: "kimi" }] }] })
    expect(run({ policy: rules, subagentType: "reviewer" }).ordered[0]!.provider).toBe("kimi")
    expect(run({ policy: rules, subagentType: "reviewer" }).taskKind).toBe("review")
  })
})

describe("effort ceiling", () => {
  it("lowers a deeper ask and says so", () => {
    const rules = policy({ ceiling: { maxEffort: "high" } })
    expect(applyEffortCeiling("max", rules)).toMatchObject({ effort: "high", note: expect.stringMatching(/lowered to "high"/) })
    expect(applyEffortCeiling("ultra", rules).effort).toBe("high")
    expect(applyEffortCeiling("ultra:medium", rules).effort).toBe("medium")
    expect(applyEffortCeiling("low", rules)).toEqual({ effort: "low", note: null })
    expect(applyEffortCeiling("ultra", policy({ ceiling: { maxEffort: "ultra" } })).effort).toBe("ultra")
    expect(applyEffortCeiling("max", null)).toEqual({ effort: "max", note: null })
  })
})

describe("policy merge", () => {
  const global = { ...emptyRoutingPolicy(), revision: 2, forbid: [{ provider: "codex" }], allow: [{ provider: "claude-code" }, { provider: "kimi" }], ceiling: { maxTier: "top" as const }, priorities: [{ taskKind: "review", prefer: [{ provider: "kimi" }] }, { taskKind: "bulk", prefer: [{ provider: "acp:local-*" }] }] }
  const project = (patch: Partial<ProjectRoutingOverride>): ProjectRoutingOverride => ({ version: 1, revision: 3, updatedAt: 0, enabled: true, ...patch })

  it("unions forbid, intersects allow, takes the stricter ceiling, replaces priorities per kind", () => {
    const merged = mergeRoutingPolicy(global, project({ forbid: [{ provider: "cursor" }], allow: [{ provider: "kimi" }, { provider: "opencode" }], ceiling: { maxTier: "standard", maxEffort: "high" }, priorities: [{ taskKind: "review", prefer: [{ provider: "claude-code" }] }] }))
    expect(merged.forbid.map((r) => r.provider)).toEqual(["codex", "cursor"])
    expect(merged.allow).toEqual([{ provider: "kimi" }])
    expect(merged.ceiling).toEqual({ maxTier: "standard", maxEffort: "high" })
    expect(merged.priorities.find((p) => p.taskKind === "review")!.prefer[0]!.provider).toBe("claude-code")
    expect(merged.priorities.find((p) => p.taskKind === "bulk")).toBeTruthy()
    expect(merged.revisionKey).toBe("2:3")
  })

  it("a broader project allow never widens a narrower global one", () => {
    const narrow = { ...global, allow: [{ provider: "claude-code", model: "sonnet*" }] }
    const wide = mergeRoutingPolicy(narrow, project({ allow: [{ provider: "claude-code" }] }))
    expect(wide.allow).toEqual([{ provider: "claude-code", model: "sonnet*" }])
    const inner = mergeRoutingPolicy(global, project({ allow: [{ provider: "kimi", model: "k3" }] }))
    expect(inner.allow).toEqual([{ provider: "kimi", model: "k3" }])
  })

  it("a project with the toggle off follows the global policy as is", () => {
    const merged = mergeRoutingPolicy(global, project({ enabled: false, forbid: [{ provider: "kimi" }] }))
    expect(merged.forbid).toEqual([{ provider: "codex" }])
    expect(merged.revisionKey).toBe("2:0")
  })
})

describe("catalog annotation", () => {
  it("lists forbidden models with the reason and marks preferred ones", () => {
    const rules = policy({ forbid: [{ provider: "claude-code", model: "opus" }], priorities: [{ taskKind: "review", prefer: [{ provider: "codex" }] }] })
    const annotated = annotateCatalog(catalog(), rules, null, ["review"])
    const claude = annotated.providers.find((p) => p.id === "claude-code")!
    expect(claude.models.find((m) => m.id === "opus")!.policy).toMatch(/^forbidden: .*forbidden list/)
    expect(claude.models.find((m) => m.id === "sonnet")!.policy).toBe("allowed")
    expect(claude.state).toBe("available")
    expect(annotated.providers.find((p) => p.id === "codex")!.models[0]!.policy).toBe("preferred#1(review)")
  })

  it("marks a provider forbidden when all its models are", () => {
    const annotated = annotateCatalog(catalog(), policy({ forbid: [{ provider: "kimi" }] }), null)
    const kimi = annotated.providers.find((p) => p.id === "kimi")!
    expect(kimi.state).toBe("forbidden")
    expect(kimi.status).toMatch(/forbidden by owner policy/)
  })
})

describe("profiles", () => {
  it("runtime facts override the table and the owner overrides it last", () => {
    expect(resolveProfile("claude-code", "opus").tier).toBe("top")
    expect(resolveProfile("claude-code", "haiku").tier).toBe("light")
    expect(resolveProfile("openai:x", "m", { toolCalls: "fails" }).tools).toBe(false)
    expect(resolveProfile("acp:local-1", "m").cost).toBe("free")
    const overrides = { revision: 1, overrides: [{ provider: "claude-code", model: "sonnet", tier: "light" as const, strengths: ["review"] }] }
    expect(resolveProfile("claude-code", "sonnet", {}, overrides)).toMatchObject({ tier: "light", strengths: ["review"] })
    // The owner cannot make a failed tool test pass.
    expect(resolveProfile("openai:x", "m", { toolCalls: "fails" }, { revision: 1, overrides: [{ provider: "openai:*", tools: true }] }).tools).toBe(false)
  })

  it("checkPolicy reports the first rule that applies", () => {
    const p = resolveProfile("claude-code", "opus")
    expect(checkPolicy(null, "claude-code", "opus", p).ok).toBe(true)
    expect(checkPolicy(policy({ forbid: [{ provider: "claude-code" }], allow: [] }), "claude-code", "opus", p)).toMatchObject({ ok: false, code: "forbidden" })
    expect(checkPolicy(policy({ allow: [] }), "claude-code", "opus", p)).toMatchObject({ ok: false, code: "not-allowed" })
  })
})
