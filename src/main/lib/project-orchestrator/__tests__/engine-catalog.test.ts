import { describe, expect, it } from "vitest"
import type { SubagentCatalog, SubagentCatalogEntry } from "../../../../shared/subagent-selection"
import { CLAUDE_TASK_EFFORTS } from "../../../../shared/task-effort"
import { describeEngineLine, presentEngineCatalog, resolveTaskEngine } from "../engine-catalog"

function entry(overrides: Partial<SubagentCatalogEntry> & Pick<SubagentCatalogEntry, "id">): SubagentCatalogEntry {
  return {
    label: overrides.id, codingSubagentSupported: true, configured: true, available: true, detail: null,
    modelSource: "runtime", models: [], supportsProviderDefault: true, defaultModelId: null,
    allowsCustomModel: false, stale: false, ...overrides,
  }
}

/** Every connected kind: subscription CLIs, Kimi, a custom ACP agent, a local model, plus an unavailable one. */
const catalog: SubagentCatalog = {
  providers: [
    entry({
      id: "claude-code", label: "Claude Code", kind: "subscription", hint: "Claude",
      models: ["default", "opus", "sonnet", "haiku"].map(id => ({ id, name: id, efforts: [...CLAUDE_TASK_EFFORTS] })),
    }),
    entry({
      id: "codex", label: "Codex", kind: "subscription",
      models: ["low", "medium", "high", "xhigh"].map(effort => ({ id: `gpt-6-luna[${effort}]`, name: `GPT-6 Luna (${effort})` }))
        .concat([{ id: "gpt-5.6-terra[high]", name: "Terra" }]),
      defaultModelId: "gpt-6-luna[medium]",
    }),
    entry({
      id: "kimi", label: "Kimi", kind: "subscription", modelSource: "configured", allowsCustomModel: true,
      models: [{ id: "kimi-code/k3", name: "K3" }, { id: "kimi-code/kimi-for-coding", name: "K2.8" }],
    }),
    entry({
      id: "acp:lfm2-5-8b-qwen-code", label: "LFM2.5 8B", kind: "custom-acp", modelSource: "configured",
      allowsCustomModel: true, models: [{ id: "lfm2.5-8b-a1b-hermes", name: "lfm2.5-8b-a1b-hermes" }],
      defaultModelId: "lfm2.5-8b-a1b-hermes",
    }),
    entry({
      id: "acp:local-qwen38", label: "qwen38 · Qwen Code", kind: "local", modelSource: "configured",
      models: [{ id: "qwen3.6-27b", name: "qwen3.6-27b" }], defaultModelId: "qwen3.6-27b",
    }),
    entry({ id: "cursor", label: "Cursor", available: false, detail: "Not signed in.", modelSource: "unavailable" }),
    entry({ id: "openai:qwen38", label: "qwen38", codingSubagentSupported: false, available: false, modelSource: "unsupported" }),
  ],
}

describe("engine catalog for project tasks", () => {
  it("lists every connected kind, available first, with Codex efforts grouped under one model", () => {
    const views = presentEngineCatalog(catalog)
    expect(views.map(view => view.id)).toEqual(["claude-code", "codex", "kimi", "acp:lfm2-5-8b-qwen-code", "acp:local-qwen38", "cursor"])
    expect(views.map(view => view.kind)).toEqual(["subscription", "subscription", "subscription", "custom-acp", "local", undefined])
    const codex = views.find(view => view.id === "codex")!
    // Levels in the ids and no [ultra] id: «Ультракод» is offered as a fan-out, as in a chat on that model.
    expect(codex.models).toEqual([
      { id: "gpt-6-luna", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "medium", ultra: "fanout" },
      { id: "gpt-5.6-terra", efforts: ["high"], ultra: "fanout" },
    ])
    expect(views.find(view => view.id === "claude-code")!.models[1]).toEqual({ id: "opus", efforts: [...CLAUDE_TASK_EFFORTS] })
    expect(describeEngineLine(codex)).toContain("gpt-6-luna [effort low|medium*|high|xhigh; ultra fan-out]")
    expect(describeEngineLine(views.find(view => view.id === "cursor")!)).toContain("unavailable — Not signed in.")
  })

  it("routes a local model, a custom ACP agent, Kimi and Codex exactly as asked", () => {
    expect(resolveTaskEngine({ provider: "acp:local-qwen38", model: "qwen3.6-27b" }, catalog))
      .toEqual({ ok: true, provider: "acp:local-qwen38", model: "qwen3.6-27b", effort: null, notes: [] })
    expect(resolveTaskEngine({ provider: "acp:lfm2-5-8b-qwen-code" }, catalog))
      .toMatchObject({ ok: true, provider: "acp:lfm2-5-8b-qwen-code", model: null })
    expect(resolveTaskEngine({ provider: "kimi", model: "kimi-code/k3" }, catalog))
      .toMatchObject({ ok: true, model: "kimi-code/k3", effort: null })
    expect(resolveTaskEngine({ provider: "codex", model: "gpt-6-luna[xhigh]" }, catalog))
      .toMatchObject({ ok: true, model: "gpt-6-luna[xhigh]", effort: "xhigh" })
  })

  it("puts a Codex effort into the model id and keeps a Claude effort beside the alias", () => {
    expect(resolveTaskEngine({ provider: "codex", model: "gpt-6-luna", effort: "high" }, catalog))
      .toMatchObject({ ok: true, model: "gpt-6-luna[high]", effort: "high" })
    expect(resolveTaskEngine({ provider: "codex", effort: "low" }, catalog))
      .toMatchObject({ ok: true, model: "gpt-6-luna[low]", effort: "low" })
    expect(resolveTaskEngine({ provider: "codex", model: "gpt-6-luna[high]", effort: "xhigh" }, catalog))
      .toMatchObject({ ok: true, model: "gpt-6-luna[xhigh]" })
    expect(resolveTaskEngine({ provider: "claude-code", model: "sonnet", effort: "max" }, catalog))
      .toMatchObject({ ok: true, model: "sonnet", effort: "max" })
    expect(resolveTaskEngine({ provider: "claude-code", effort: "high" }, catalog))
      .toMatchObject({ ok: true, model: null, effort: "high" })
  })

  it("refuses unknown ids with the valid ones instead of falling back to another model", () => {
    const provider = resolveTaskEngine({ provider: "gemini" }, catalog)
    expect(provider).toMatchObject({ ok: false })
    expect(!provider.ok && provider.error).toContain("Valid providers: claude-code, codex, kimi, acp:lfm2-5-8b-qwen-code, acp:local-qwen38")

    const local = resolveTaskEngine({ provider: "acp:local-qwen38", model: "qwen3-235b" }, catalog)
    expect(!local.ok && local.error).toMatch(/Unknown model "qwen3-235b" for acp:local-qwen38\. Did you mean "qwen3\.6-27b"\? Valid models: qwen3\.6-27b/)

    const claude = resolveTaskEngine({ provider: "claude-code", model: "opus-9" }, catalog)
    expect(!claude.ok && claude.error).toContain("Did you mean \"opus\"")

    const codex = resolveTaskEngine({ provider: "codex", model: "gpt-6-luna[ultra]" }, catalog)
    expect(codex.ok).toBe(false)

    const unavailable = resolveTaskEngine({ provider: "cursor" }, catalog)
    expect(!unavailable.ok && unavailable.error).toMatch(/unavailable: Not signed in/)

    const chatOnly = resolveTaskEngine({ provider: "openai:qwen38" }, catalog)
    expect(chatOnly.ok).toBe(false)
  })

  it("refuses an effort the provider or model does not take", () => {
    expect(resolveTaskEngine({ provider: "kimi", effort: "high" }, catalog)).toMatchObject({ ok: false, error: expect.stringContaining("lists no effort levels for its default model") })
    expect(resolveTaskEngine({ provider: "kimi", model: "kimi-code/k3", effort: "high" }, catalog)).toMatchObject({ ok: false, error: expect.stringContaining("takes no effort level") })
    expect(resolveTaskEngine({ provider: "acp:local-qwen38", effort: "low" }, catalog)).toMatchObject({ ok: false })
    expect(resolveTaskEngine({ provider: "codex", model: "gpt-5.6-terra", effort: "low" }, catalog))
      .toMatchObject({ ok: false, error: expect.stringContaining("Valid: high") })
    expect(resolveTaskEngine({ provider: "claude-code", model: "opus", effort: "turbo" }, catalog))
      .toMatchObject({ ok: false, error: expect.stringContaining("low, medium, high, xhigh, max") })
  })

  it("accepts a full Claude model id and an unlisted model only where nothing is listed, with a note", () => {
    expect(resolveTaskEngine({ provider: "claude-code", model: "claude-opus-5-5", effort: "high" }, catalog))
      .toMatchObject({ ok: true, model: "claude-opus-5-5", effort: "high", notes: [expect.stringContaining("passed to Claude Code as is")] })
    const unlisted: SubagentCatalog = { providers: [entry({ id: "kimi", label: "Kimi", modelSource: "configured", allowsCustomModel: true })] }
    expect(resolveTaskEngine({ provider: "kimi", model: "kimi-k2-turbo-preview" }, unlisted))
      .toMatchObject({ ok: true, model: "kimi-k2-turbo-preview", notes: [expect.stringContaining("not checked")] })
  })

  it("ultra: listed per model, native or fan-out for Claude, the [ultra] id for Codex, refused elsewhere", () => {
    const withUltra: SubagentCatalog = {
      providers: [
        entry({
          id: "claude-code", label: "Claude Code",
          models: [
            { id: "opus", name: "opus", efforts: [...CLAUDE_TASK_EFFORTS], ultra: "native" },
            { id: "sonnet", name: "sonnet", efforts: [...CLAUDE_TASK_EFFORTS], ultra: "fanout" },
            { id: "haiku", name: "haiku", efforts: ["off", "on"] },
          ],
        }),
        entry({
          id: "codex", label: "Codex",
          models: ["high", "ultra"].map(effort => ({ id: `gpt-6-luna[${effort}]`, name: effort })).concat([{ id: "gpt-5.6-terra[high]", name: "Terra" }]),
        }),
        catalog.providers.find(item => item.id === "kimi")!,
      ],
    }
    const views = presentEngineCatalog(withUltra)
    const claude = views.find(view => view.id === "claude-code")!
    expect(claude.models.map(model => model.ultra)).toEqual(["native", "fanout", undefined])
    expect(describeEngineLine(claude)).toContain("opus [effort low|medium|high|xhigh|max; ultra native]")
    expect(describeEngineLine(claude)).toContain("sonnet [effort low|medium|high|xhigh|max; ultra fan-out]")
    const codex = views.find(view => view.id === "codex")!
    expect(codex.models[0]).toEqual({ id: "gpt-6-luna", efforts: ["high"], ultra: "native" })

    expect(resolveTaskEngine({ provider: "claude-code", model: "opus", effort: "ultra" }, withUltra))
      .toMatchObject({ ok: true, model: "opus", effort: "ultra", notes: [expect.stringContaining("own ultracode")] })
    expect(resolveTaskEngine({ provider: "claude-code", model: "sonnet", effort: "ultra" }, withUltra))
      .toMatchObject({ ok: true, effort: "ultra", notes: [expect.stringContaining("fan the work out")] })
    expect(resolveTaskEngine({ provider: "claude-code", model: "haiku", effort: "ultra" }, withUltra))
      .toMatchObject({ ok: false, error: expect.stringContaining("Models with it: opus, sonnet") })
    expect(resolveTaskEngine({ provider: "codex", model: "gpt-6-luna", effort: "ultra" }, withUltra))
      .toMatchObject({ ok: true, model: "gpt-6-luna[ultra]", effort: "ultra" })
    expect(resolveTaskEngine({ provider: "codex", model: "gpt-6-luna[ultra]" }, withUltra))
      .toMatchObject({ ok: true, model: "gpt-6-luna[ultra]", effort: "ultra" })
    // A model without the mode is refused with the ones that have it.
    expect(resolveTaskEngine({ provider: "kimi", model: "kimi-code/k3", effort: "ultra" }, withUltra))
      .toMatchObject({ ok: false, error: expect.stringContaining("Kimi model kimi-code/k3 has no ultra mode") })
    expect(resolveTaskEngine({ provider: "acp:local-qwen38", model: "qwen3.6-27b", effort: "ultra" }, catalog))
      .toMatchObject({ ok: false, error: expect.stringContaining("has no ultra mode") })
  })
})

/** The review of the merged branch: one test per problem it found. */
describe("review fixes", () => {
  const five = [...CLAUDE_TASK_EFFORTS]
  const kimiLevels = { levels: ["low", "high", "max"] as Array<"low" | "high" | "max">, defaultLevel: "high" as const, ultra: "fanout" as const }
  const fixed: SubagentCatalog = {
    providers: [
      entry({
        id: "claude-code", label: "Claude Code",
        models: [
          { id: "default", name: "Default", efforts: five, ultra: "native" },
          { id: "opus", name: "Opus", efforts: five, ultra: "native" },
          { id: "sonnet", name: "Sonnet", efforts: five, ultra: "fanout" },
          { id: "haiku", name: "Haiku", efforts: ["off", "on"] },
        ],
      }),
      entry({
        id: "codex", label: "Codex", defaultModelId: "gpt-6-luna[medium]",
        models: ["medium", "high", "ultra"].map(effort => ({ id: `gpt-6-luna[${effort}]`, name: effort }))
          .concat(["medium", "high", "xhigh"].map(effort => ({ id: `gpt-5.6-terra[${effort}]`, name: effort }))),
      }),
      entry({
        id: "kimi", label: "Kimi", modelSource: "configured", allowsCustomModel: true, ownDefaultModelId: "kimi-code/k3.1-pro",
        models: [
          { id: "kimi-code/k3.1-pro", name: "K3.1 Pro", reasoning: kimiLevels, efforts: [...kimiLevels.levels], ultra: "fanout" },
          { id: "kimi-code/k2", name: "K2", efforts: ["off", "on"] },
          { id: "kimi-code/plain", name: "Plain" },
        ],
      }),
    ],
  }

  it("1: «Ультракод» keeps the chosen level: ultra:<level> for Claude, checked against the model", () => {
    expect(resolveTaskEngine({ provider: "claude-code", model: "sonnet", effort: "ultra:low" }, fixed))
      .toMatchObject({ ok: true, model: "sonnet", effort: "ultra:low", notes: [expect.stringContaining("effort low")] })
    expect(resolveTaskEngine({ provider: "claude-code", model: "opus", effort: "ultra:high" }, fixed))
      .toMatchObject({ ok: true, model: "opus", effort: "ultra:high", notes: [expect.stringContaining("own ultracode mode at effort high")] })
    expect(resolveTaskEngine({ provider: "claude-code", model: "opus", effort: "ultra:turbo" }, fixed))
      .toMatchObject({ ok: false, error: expect.stringContaining("Valid: low, medium, high, xhigh, max") })
    expect(resolveTaskEngine({ provider: "claude-code", model: "haiku", effort: "ultra:on" }, fixed)).toMatchObject({ ok: false })
    expect(resolveTaskEngine({ provider: "claude-code", model: "opus", effort: "ultra:" }, fixed))
      .toMatchObject({ ok: false, error: expect.stringContaining("is not valid") })
  })

  it("2: a Codex model without [ultra] fans out at the level its id carries; [ultra] stays its own level", () => {
    const views = presentEngineCatalog(fixed)
    const codex = views.find(view => view.id === "codex")!
    expect(codex.models.map(model => [model.id, model.ultra])).toEqual([["gpt-6-luna", "native"], ["gpt-5.6-terra", "fanout"]])
    expect(describeEngineLine(codex)).toContain("gpt-5.6-terra [effort medium|high|xhigh; ultra fan-out]")
    // Settings «Ультракод · Высокий» on terra resolves to the [high] id plus ultra.
    expect(resolveTaskEngine({ provider: "codex", model: "gpt-5.6-terra[high]", effort: "ultra" }, fixed))
      .toMatchObject({ ok: true, model: "gpt-5.6-terra[high]", effort: "ultra", notes: [expect.stringContaining("fan the work out")] })
    // The orchestrator names the base: the chosen level, else the deepest.
    expect(resolveTaskEngine({ provider: "codex", model: "gpt-5.6-terra", effort: "ultra:medium" }, fixed))
      .toMatchObject({ ok: true, model: "gpt-5.6-terra[medium]", effort: "ultra" })
    expect(resolveTaskEngine({ provider: "codex", model: "gpt-5.6-terra", effort: "ultra" }, fixed))
      .toMatchObject({ ok: true, model: "gpt-5.6-terra[xhigh]", effort: "ultra" })
    expect(resolveTaskEngine({ provider: "codex", model: "gpt-6-luna", effort: "ultra" }, fixed))
      .toMatchObject({ ok: true, model: "gpt-6-luna[ultra]", effort: "ultra", notes: [] })
    expect(resolveTaskEngine({ provider: "codex", model: "gpt-6-luna", effort: "ultra:high" }, fixed))
      .toMatchObject({ ok: false, error: expect.stringContaining("its own level") })
    // Kimi has no multi-agent mode: its level plus the fan-out guide.
    expect(resolveTaskEngine({ provider: "kimi", model: "kimi-code/k3.1-pro", effort: "ultra:low" }, fixed))
      .toMatchObject({ ok: true, model: "kimi-code/k3.1-pro", effort: "ultra:low", notes: [expect.stringContaining("fan the work out")] })
    expect(resolveTaskEngine({ provider: "kimi", model: "kimi-code/k2", effort: "ultra" }, fixed))
      .toMatchObject({ ok: false, error: expect.stringContaining("Models with it: kimi-code/k3.1-pro") })
  })

  it("3: a level written as a suffix of a Claude or Kimi model is the effort, never the stored model", () => {
    expect(resolveTaskEngine({ provider: "claude-code", model: "opus[high]" }, fixed))
      .toMatchObject({ ok: true, model: "opus", effort: "high", notes: [expect.stringContaining('read as model "opus" with effort "high"')] })
    // The effort passed wins over the suffix, and the note says so.
    expect(resolveTaskEngine({ provider: "claude-code", model: "opus[high]", effort: "low" }, fixed))
      .toMatchObject({ ok: true, model: "opus", effort: "low", notes: [expect.stringContaining("(the effort passed)")] })
    expect(resolveTaskEngine({ provider: "claude-code", model: "opus[ultra]" }, fixed))
      .toMatchObject({ ok: true, model: "opus", effort: "ultra" })
    expect(resolveTaskEngine({ provider: "claude-code", model: "claude-opus-5-5[max]" }, fixed))
      .toMatchObject({ ok: true, model: "claude-opus-5-5", effort: "max" })
    expect(resolveTaskEngine({ provider: "kimi", model: "kimi-code/k3.1-pro[high]" }, fixed))
      .toMatchObject({ ok: true, model: "kimi-code/k3.1-pro", effort: "high" })
    // A level the model does not take is refused, not carried in the id.
    expect(resolveTaskEngine({ provider: "claude-code", model: "haiku[high]" }, fixed))
      .toMatchObject({ ok: false, error: expect.stringContaining("Valid: off, on") })
    expect(resolveTaskEngine({ provider: "kimi", model: "kimi-code/plain[high]" }, fixed))
      .toMatchObject({ ok: false, error: expect.stringContaining("Unknown model") })
    // Codex writes the level into its ids: an id it does not list stays unknown.
    expect(resolveTaskEngine({ provider: "codex", model: "gpt-5.6-terra[ultra]" }, fixed))
      .toMatchObject({ ok: false, error: expect.stringContaining("Unknown model") })
    for (const input of [{ model: "opus[high]" }, { model: "opus[high]", effort: "low" }, { model: "opus[ultra]" }, { model: "kimi-code/k3.1-pro[high]", provider: "kimi" }]) {
      const choice = resolveTaskEngine({ provider: "claude-code", ...input }, fixed)
      expect(choice.ok && choice.model).not.toMatch(/\[/)
    }
  })

  it("4: Claude [1m] rows are models of their own, whatever the order", () => {
    const rows = (ids: string[]): SubagentCatalog => ({
      providers: [entry({ id: "claude-code", label: "Claude Code", models: ids.map(id => ({ id, name: id, efforts: five, ultra: "native" as const })) })],
    })
    const listed = rows(["default", "opus", "opus[1m]", "sonnet", "sonnet[1m]", "haiku"])
    const claude = presentEngineCatalog(listed)[0]!
    expect(claude.models.map(model => model.id)).toEqual(["default", "opus", "opus[1m]", "sonnet", "sonnet[1m]", "haiku"])
    expect(claude.models.every(model => !model.efforts!.includes("1m"))).toBe(true)
    expect(describeEngineLine(claude)).toContain("opus[1m] [effort low|medium|high|xhigh|max; ultra native]")
    expect(resolveTaskEngine({ provider: "claude-code", model: "opus[1m]", effort: "high" }, listed))
      .toMatchObject({ ok: true, model: "opus[1m]", effort: "high" })
    expect(resolveTaskEngine({ provider: "claude-code", model: "opus", effort: "1m" }, listed))
      .toMatchObject({ ok: false, error: expect.stringContaining("Valid: low, medium, high, xhigh, max") })
    // The [1m] row first: the bare alias keeps its own levels and ultra.
    const reversed = rows(["default", "sonnet[1m]", "sonnet"])
    expect(resolveTaskEngine({ provider: "claude-code", model: "sonnet", effort: "high" }, reversed)).toMatchObject({ ok: true, model: "sonnet", effort: "high" })
    expect(resolveTaskEngine({ provider: "claude-code", model: "sonnet", effort: "ultra" }, reversed)).toMatchObject({ ok: true, model: "sonnet", effort: "ultra" })
  })

  it("6: an effort without a model is checked against the model the provider then runs", () => {
    expect(resolveTaskEngine({ provider: "kimi", effort: "high" }, fixed)).toMatchObject({ ok: true, model: null, effort: "high" })
    expect(resolveTaskEngine({ provider: "kimi", effort: "xhigh" }, fixed))
      .toMatchObject({ ok: false, error: expect.stringContaining("Valid: low, high, max") })
    expect(resolveTaskEngine({ provider: "kimi", effort: "ultra" }, fixed)).toMatchObject({ ok: true, model: null, effort: "ultra" })
    expect(describeEngineLine(presentEngineCatalog(fixed).find(view => view.id === "kimi")!)).toContain("default (model omitted) kimi-code/k3.1-pro")
    // Claude: the `default` row; Codex: its catalog default.
    expect(resolveTaskEngine({ provider: "claude-code", effort: "ultra" }, fixed))
      .toMatchObject({ ok: true, model: null, effort: "ultra", notes: [expect.stringContaining("own ultracode")] })
    expect(resolveTaskEngine({ provider: "codex", effort: "high" }, fixed)).toMatchObject({ ok: true, model: "gpt-6-luna[high]", effort: "high" })
  })

  it("9: an effort for a full Claude id is checked against the CLI's model table, not a neighbour's levels", () => {
    expect(resolveTaskEngine({ provider: "claude-code", model: "claude-sonnet-4-6", effort: "xhigh" }, fixed))
      .toMatchObject({ ok: false, error: expect.stringContaining("Valid: low, medium, high, max") })
    expect(resolveTaskEngine({ provider: "claude-code", model: "claude-sonnet-4-6", effort: "max" }, fixed)).toMatchObject({ ok: true, effort: "max" })
    // Budget-only: thinking on or off, no effort level and no ultra.
    expect(resolveTaskEngine({ provider: "claude-code", model: "claude-haiku-4-5", effort: "high" }, fixed))
      .toMatchObject({ ok: false, error: expect.stringContaining("Valid: off, on") })
    expect(resolveTaskEngine({ provider: "claude-code", model: "claude-haiku-4-5", effort: "off" }, fixed)).toMatchObject({ ok: true, effort: "off" })
    expect(resolveTaskEngine({ provider: "claude-code", model: "claude-haiku-4-5", effort: "ultra" }, fixed))
      .toMatchObject({ ok: false, error: expect.stringContaining("has no ultra mode") })
    // A model the table does not know: accepted, and the result says the level is unchecked.
    const unknown = resolveTaskEngine({ provider: "claude-code", model: "claude-nova-9", effort: "xhigh" }, fixed)
    expect(unknown).toMatchObject({ ok: true, model: "claude-nova-9", effort: "xhigh" })
    expect(unknown.ok && unknown.notes.join(" ")).toContain("does not know the levels")
    // A known one in the table: ultra is decided by the turn (native where the CLI runs it).
    expect(resolveTaskEngine({ provider: "claude-code", model: "claude-opus-5-5", effort: "ultra" }, fixed))
      .toMatchObject({ ok: true, effort: "ultra", notes: [expect.anything(), expect.stringContaining("where Claude Code runs it")] })
  })
})
