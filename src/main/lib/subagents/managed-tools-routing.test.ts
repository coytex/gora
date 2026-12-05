import { beforeEach, describe, expect, it, vi } from "vitest"
import { emptyRoutingPolicy } from "../../../shared/subagent-routing"

const fakes = vi.hoisted(() => ({
  run: vi.fn(), catalog: vi.fn(), runs: [] as any[], inputs: new Map<string, any>(), policy: null as any,
}))
vi.mock("../project-orchestrator/subagent-bridge", () => ({ runManagedSubagentToText: fakes.run }))
vi.mock("./catalog", () => ({ getSubagentCatalog: fakes.catalog }))
vi.mock("./routing-store", () => ({ getEffectiveRoutingPolicy: () => fakes.policy, projectIdOfChat: () => "p1", readProfileOverrides: () => null }))
vi.mock("../runs/registry", () => ({
  getRunRegistry: () => ({
    listChildren: (parentRunId: string) => fakes.runs.filter((run) => run.parentRunId === parentRunId),
    get: (runId: string) => fakes.runs.find((run) => run.id === runId) ?? null,
    getInput: (runId: string) => fakes.inputs.get(runId) ?? null,
    cancel: vi.fn(),
  }),
}))
vi.mock("./activity-registry", () => ({ subagentActivityRegistry: { get: () => undefined } }))

import { createManagedAcpTools } from "./managed-tools"

const context = { parent: { runId: "parent", chatId: "chat", subChatId: "sub" }, provider: "claude-code", cwd: "/p", mode: "agent" as const }
const execute = (tool: any, input: unknown) => tool.execute(input, { toolCallId: "x", messages: [] })
const json = async (tool: any, input: unknown = {}) => JSON.parse((await execute(tool, input)).content[0].text)
const entry = (id: string, models: string[], extra: Record<string, unknown> = {}) => ({
  id, label: id, codingSubagentSupported: true, configured: true, available: true, detail: null, modelSource: "runtime", state: "available",
  models: models.map((name) => ({ id: name, name })), supportsProviderDefault: true, defaultModelId: models[0] ?? null, allowsCustomModel: false, stale: false, kind: "subscription", ...extra,
})
const policy = (patch: Record<string, unknown> = {}) => { const { version: _v, ...base } = emptyRoutingPolicy(); return { ...base, revisionKey: "1:0", ...patch } }

beforeEach(() => {
  vi.clearAllMocks()
  fakes.runs = []; fakes.inputs.clear(); fakes.policy = policy()
  fakes.run.mockResolvedValue("ok")
  fakes.catalog.mockResolvedValue({ providers: [entry("claude-code", ["opus", "sonnet", "haiku"]), entry("codex", ["gpt-6[medium]"]), entry("kimi", ["k3"])] })
})

describe("routing in the managed tools", () => {
  it("Task takes taskKind and requires and hands them to the bridge", async () => {
    await execute(createManagedAcpTools(context).Task, { subagent_type: "explore", description: "d", prompt: "p", idempotencyKey: "k1", taskKind: "review", requires: ["vision"] })
    expect(fakes.run.mock.calls[0][0]).toMatchObject({ taskKind: "review", requires: ["vision"] })
    const bad = await execute(createManagedAcpTools(context).Task, { subagent_type: "explore", description: "d", prompt: "p", idempotencyKey: "k2", requires: ["flying"] })
    expect(bad.isError).toBe(true)
  })

  it("subagent_recommend gives the top 3 with reasons and leaves out what the policy forbids", async () => {
    fakes.policy = policy({ forbid: [{ provider: "claude-code", model: "opus" }] })
    const result = await json(createManagedAcpTools(context).subagent_recommend, { taskKind: "design" })
    expect(result.recommendations).toHaveLength(3)
    expect(result.recommendations.map((item: any) => `${item.provider}/${item.model}`)).not.toContain("claude-code/opus")
    expect(result.recommendations[0]).toMatchObject({ rank: 1, why: expect.any(Array), tier: expect.any(String) })
    expect(result.notRecommended[0]).toMatchObject({ provider: "claude-code", model: "opus", because: expect.stringMatching(/forbidden list/) })
    expect(result.rationale[0]).toMatch(/leads for design/)
  })

  it("subagent_recommend honours the owner's priority and says when the policy leaves nothing", async () => {
    fakes.policy = policy({ priorities: [{ taskKind: "review", prefer: [{ provider: "kimi" }], strict: true }] })
    expect((await json(createManagedAcpTools(context).subagent_recommend, { taskKind: "review" })).recommendations.map((item: any) => item.provider)).toEqual(["kimi"])
    fakes.policy = policy({ allow: [] })
    const none = await json(createManagedAcpTools(context).subagent_recommend, { taskKind: "review" })
    expect(none.recommendations).toEqual([])
    expect(none.rationale[0]).toMatch(/No engine is both allowed/)
  })

  it("subagent_catalog lists forbidden entries with the reason, the profiles and the owner's rules in words", async () => {
    fakes.policy = policy({ forbid: [{ provider: "kimi" }, { provider: "claude-code", model: "opus" }], ceiling: { maxEffort: "high" } })
    const result = await json(createManagedAcpTools(context).subagent_catalog)
    const claude = result.providers.find((item: any) => item.id === "claude-code")
    expect(claude.state).toBe("available")
    expect(claude.models.find((model: any) => model.id === "opus").policy).toMatch(/^forbidden: .*forbidden list/)
    expect(claude.models.find((model: any) => model.id === "sonnet")).toMatchObject({ policy: "allowed", profile: { tier: "standard", strengths: expect.any(Array) } })
    expect(result.providers.find((item: any) => item.id === "kimi")).toMatchObject({ state: "forbidden", status: expect.stringMatching(/forbidden by owner policy/) })
    expect(result.routing.rules.join(" ")).toMatch(/Never use: kimi, claude-code\/opus.*effort deeper than "high"/)
    expect(result.routing.recommendFor.review.length).toBeGreaterThan(0)
    expect(result.routing.recommendFor.review).not.toContain("kimi/k3")
  })

  it("subagent_status names the engine a child really runs on and why it moved", async () => {
    fakes.runs = [{ id: "c1", parentRunId: "parent", status: "running", provider: "kimi", resolvedModel: null, acceptedAt: 1, startedAt: 1, finishedAt: null }]
    fakes.inputs.set("c1", { requestedSelection: { description: "d" }, model: "k3", effort: "high", selection: { fallbackNote: "Claude is limited; moved to Kimi." } })
    const result = await json(createManagedAcpTools(context).subagent_status)
    expect(result.subagents[0]).toMatchObject({ engine: { provider: "kimi", model: "k3", effort: "high" }, moved: "Claude is limited; moved to Kimi." })
  })
})
