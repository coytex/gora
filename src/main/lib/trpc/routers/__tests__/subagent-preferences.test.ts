import { describe, expect, it, vi } from "vitest"
import { emptyRoutingPolicy, mergeRoutingPolicy } from "../../../../../shared/subagent-routing"
import { createHeadlessContext, createLocalRendererContext, router } from "../../index"
import { createSubagentPreferencesProcedures, type SubagentPreferencesProcedureDependencies } from "../subagent-preferences"
import type { SaveSubagentDefaultsResult, SubagentDefaultPolicy } from "../../../../../shared/subagent-selection"

const routing = vi.hoisted(() => ({ policy: null as unknown, projectId: undefined as unknown }))
vi.mock("../../../subagents/routing-store", async (orig) => ({
  ...(await orig<object>()),
  getEffectiveRoutingPolicy: (projectId: unknown) => { routing.projectId = projectId; return routing.policy },
  readProfileOverrides: () => null,
}))

const localContext = () => createLocalRendererContext({ getWindow: () => null, windowId: null })
const setup = (overrides: Partial<SubagentPreferencesProcedureDependencies> = {}) => {
  let policy: SubagentDefaultPolicy | null = null
  const database = {}
  const deps: SubagentPreferencesProcedureDependencies = {
    assertRuntime() {},
    scope: () => ({ database, profileKey: "server/profile" }),
    defaults: () => policy,
    save: input => {
      if ((policy?.revision ?? 0) !== input.expectedRevision) return { ok: false, reason: "conflict", current: policy }
      policy = { provider: input.provider, model: input.model, revision: input.expectedRevision + 1, updatedAt: 1 }
      return { ok: true, policy }
    },
    catalog: async ({ provider } = {}) => ({ providers: [{
      id: provider!, label: "Codex", codingSubagentSupported: true, configured: true, available: true,
      detail: null, modelSource: "runtime", models: [{ id: "exact/model", name: "Account model" }],
      defaultModelId: "exact/model", supportsProviderDefault: true, allowsCustomModel: false, stale: false,
    }] }),
    ...overrides,
  }
  const procedures = router(createSubagentPreferencesProcedures(deps))
  return { caller: procedures.createCaller(localContext()), internal: procedures.createCaller(createHeadlessContext("model-tool")), policy: () => policy }
}
const input = { expectedRevision: 0, provider: "codex", model: "exact/model", profileKey: "server/profile" }

describe("subagent preference procedures", () => {
  it("reads without initialization and saves only an explicit valid user choice", async () => {
    const { caller, policy } = setup()
    expect(await caller.defaults()).toBeNull()
    expect(policy()).toBeNull()
    expect(await caller.saveDefaults(input)).toMatchObject({ ok: true, policy: { provider: "codex", model: "exact/model", revision: 1 } })
  })

  it("denies model-tool mutation before provider discovery or persistence", async () => {
    const { internal, policy } = setup({ catalog: async () => { throw new Error("Forbidden discovery") } })
    await expect(internal.saveDefaults(input)).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(policy()).toBeNull()
  })

  it("rejects a stale profile hint without changing the active policy", async () => {
    const { caller, policy } = setup()
    await expect(caller.saveDefaults({ ...input, profileKey: "another/profile" })).rejects.toThrow(/profile/i)
    expect(policy()).toBeNull()
  })

  it("retains a lost CAS race and returns the current revision without retry", async () => {
    const result: SaveSubagentDefaultsResult = { ok: false, reason: "conflict", current: { provider: "cursor", model: "other[]", revision: 2, updatedAt: 1 } }
    const { caller } = setup({ save: () => result })
    expect(await caller.saveDefaults(input)).toEqual(result)
  })

  it("does not save a choice that disappeared from the runtime catalog", async () => {
    const { caller, policy } = setup()
    await expect(caller.saveDefaults({ ...input, model: "missing/model" })).rejects.toThrow(/model|catalog/i)
    expect(policy()).toBeNull()
  })

  it("retains a provider-default marker instead of rewriting it to a discovered model", async () => {
    const { caller } = setup()
    expect(await caller.saveDefaults({ ...input, model: null })).toMatchObject({ ok: true, policy: { model: null } })
  })

  it("refuses a save after the active SQLite profile changed during discovery", async () => {
    let database = {}
    const { caller, policy } = setup({
      scope: () => ({ database, profileKey: "server/profile" }),
      catalog: async ({ provider } = {}) => {
        database = {}
        return { providers: [{ id: provider!, label: "Codex", codingSubagentSupported: true, configured: true, available: true, detail: null,
          modelSource: "runtime", models: [{ id: "exact/model", name: "Account" }], defaultModelId: null,
          supportsProviderDefault: true, allowsCustomModel: false, stale: false }] }
      },
    })
    await expect(caller.saveDefaults(input)).rejects.toThrow(/profile/i)
    expect(policy()).toBeNull()
  })

  it("honors a fenced runtime before any preference/database access", async () => {
    const { caller } = setup({ assertRuntime() { throw new Error("Profile fenced") }, defaults() { throw new Error("Must not access owner DB") } })
    await expect(caller.defaults()).rejects.toThrow("Profile fenced")
    await expect(caller.saveDefaults(input)).rejects.toThrow("Profile fenced")
  })

  it("catalog with policy marks the engines and models the owner's rules forbid; without it the catalog is untouched", async () => {
    routing.policy = mergeRoutingPolicy({ ...emptyRoutingPolicy(), version: 1, forbid: [{ provider: "codex", model: "exact/model" }] }, null)
    const { caller } = setup()
    const plain = await caller.catalog({ provider: "codex" })
    expect(plain.providers[0]).not.toHaveProperty("state")
    expect(plain.providers[0]!.models[0]).not.toHaveProperty("policy")
    const marked = await caller.catalog({ provider: "codex", policy: true, projectId: "project-1" })
    expect(routing.projectId).toBe("project-1")
    expect(marked.providers[0]).toMatchObject({ state: "forbidden", status: expect.stringContaining("forbidden by owner policy") })
    expect(marked.providers[0]!.models[0]!.policy).toMatch(/^forbidden: .*forbidden list/)
    // No rules: every model reads «allowed» and nothing is forbidden.
    routing.policy = mergeRoutingPolicy(emptyRoutingPolicy() as never, null)
    const open = await setup().caller.catalog({ policy: true, provider: "codex" })
    expect(open.providers[0]).not.toHaveProperty("state", "forbidden")
    expect(open.providers[0]!.models[0]!.policy).toBe("allowed")
  })
})
