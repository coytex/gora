import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SubagentCatalog, SubagentCatalogEntry } from "../../../../shared/subagent-selection"

/** project_tasks: the engine catalog it shows and the engine create hands to the task. */
const state = vi.hoisted(() => ({
  created: [] as any[],
  catalog: null as any,
  catalogFails: false,
  configured: null as any,
  main: { provider: "claude-code", model: "opus" } as null | { provider: string; model: string | null },
}))
vi.mock("../../db", () => ({ chats: {}, projects: {}, subChats: {}, getDatabase: () => ({}) }))
vi.mock("ai", () => ({ tool: (definition: any) => definition }))
vi.mock("../git", () => ({ applyIntegration: vi.fn(), previewIntegration: vi.fn() }))
vi.mock("../../runs/registry", () => ({ getRunRegistry: () => ({ activeForSubChat: () => null }) }))
vi.mock("../../models/config", () => ({ resolvePurpose: vi.fn(async () => state.configured) }))
vi.mock("../../subagents/catalog", () => ({
  getSubagentCatalog: vi.fn(async (input?: { provider?: string }) => {
    if (state.catalogFails) throw new Error("discovery timed out")
    const catalog = state.catalog as SubagentCatalog
    return input?.provider ? { providers: catalog.providers.filter(entry => entry.id === input.provider) } : catalog
  }),
}))
vi.mock("../repository", () => ({
  createProjectTask: vi.fn(async (input: any) => {
    state.created.push(input)
    return { created: true, scopeWarnings: [], task: { id: "t1", title: input.title, status: "queued", provider: input.provider, model: input.model ?? null, effort: input.effort ?? null, mode: "agent", scopePaths: [], report: null, lastError: null, taskChatId: "task-chat" } }
  }),
  getOrchestratorSubChat: () => state.main,
  getProjectChat: (id: string) => id === "project-chat" ? { id: "project-chat", projectId: "project" } : null,
  getTask: vi.fn(), getTaskByChat: vi.fn(), getTaskByIdempotencyKey: () => null, listTasks: () => [], updateTask: vi.fn(),
}))
vi.mock("../runner", () => ({
  projectTaskRunner: {
    enqueue: vi.fn(),
    whenIdle: vi.fn(async () => {}),
    queueInfo: vi.fn(async () => null),
    slotsFor: vi.fn(async () => ({ project: { running: 0, queued: 0, limit: 8, free: 8 }, engines: [] })),
    validateModel: vi.fn(async (_provider: string, model: string | null) => ({ status: "unchecked", model, reason: "offline" })),
  },
}))
vi.mock("../execution-view", () => ({
  getTaskExecutionView: (task: any) => ({ ...task, execution: { currentRunId: null, activeRunIds: [], reportIsCurrent: false } }),
  getTaskExecutionViews: (tasks: any[]) => tasks,
}))

import { runProjectTasksTool, settingsTaskEffort } from "../tools"
import { checkTaskModel } from "../model-catalog"

function entry(overrides: Partial<SubagentCatalogEntry> & Pick<SubagentCatalogEntry, "id">): SubagentCatalogEntry {
  return {
    label: overrides.id, codingSubagentSupported: true, configured: true, available: true, detail: null,
    modelSource: "runtime", models: [], supportsProviderDefault: true, defaultModelId: null,
    allowsCustomModel: false, stale: false, ...overrides,
  }
}

const context = { chatId: "project-chat", subChatId: "main" }
const create = (input: Record<string, unknown>) =>
  runProjectTasksTool({ action: "create", title: "Rename helpers", objective: "Rename the helpers", ...input }, context)

beforeEach(() => {
  state.created = []
  state.catalogFails = false
  state.configured = null
  state.main = { provider: "claude-code", model: "opus" }
  state.catalog = {
    providers: [
      entry({ id: "claude-code", label: "Claude Code", kind: "subscription", models: ["opus", "sonnet"].map(id => ({ id, name: id, efforts: ["low", "medium", "high", "xhigh", "max"] })) }),
      entry({ id: "codex", label: "Codex", kind: "subscription", hint: "Heavy coding and review.",
        models: ["low", "medium", "high"].map(effort => ({ id: `gpt-6-luna[${effort}]`, name: "GPT-6 Luna" })), defaultModelId: "gpt-6-luna[medium]" }),
      entry({ id: "kimi", label: "Kimi", kind: "subscription", modelSource: "configured", allowsCustomModel: true, models: [{ id: "kimi-code/k3", name: "K3" }] }),
      entry({ id: "acp:lfm2-5-8b-qwen-code", label: "LFM2.5 8B", kind: "custom-acp", modelSource: "configured", allowsCustomModel: true,
        models: [{ id: "lfm2.5-8b-a1b-hermes", name: "lfm2.5-8b-a1b-hermes" }], defaultModelId: "lfm2.5-8b-a1b-hermes" }),
      entry({ id: "acp:local-qwen38", label: "qwen38 · Qwen Code", kind: "local", modelSource: "configured",
        models: [{ id: "qwen3.6-27b", name: "qwen3.6-27b" }], defaultModelId: "qwen3.6-27b" }),
      entry({ id: "openai:qwen38", label: "qwen38", codingSubagentSupported: false, available: false, modelSource: "unsupported" }),
    ],
  }
})

describe("project_tasks action=providers", () => {
  it("lists every connected kind with exact ids, efforts, hints and the omitted-provider default", async () => {
    state.configured = { provider: "kimi", modelId: null }
    const result = await runProjectTasksTool({ action: "providers" }, context) as any
    expect(result.ok).toBe(true)
    expect(result.providers.map((p: any) => [p.id, p.kind])).toEqual([
      ["claude-code", "subscription"], ["codex", "subscription"], ["kimi", "subscription"],
      ["acp:lfm2-5-8b-qwen-code", "custom-acp"], ["acp:local-qwen38", "local"],
    ])
    expect(result.providers[1]).toMatchObject({ hint: "Heavy coding and review.", defaultModel: "gpt-6-luna[medium]",
      models: [{ id: "gpt-6-luna", efforts: ["low", "medium", "high"], defaultEffort: "medium" }] })
    expect(result.defaults.whenProviderOmitted).toContain("kimi/default model")
  })
})

describe("project_tasks action=create", () => {
  it("routes a task to a local model through its Qwen Code wrapper", async () => {
    const result = await create({ provider: "acp:local-qwen38", model: "qwen3.6-27b" }) as any
    expect(result).toMatchObject({ ok: true, engine: "acp:local-qwen38/qwen3.6-27b" })
    expect(state.created[0]).toMatchObject({ provider: "acp:local-qwen38", model: "qwen3.6-27b", effort: null })
  })

  it("routes a task to a custom ACP agent with its own model", async () => {
    expect(await create({ provider: "acp:lfm2-5-8b-qwen-code" })).toMatchObject({ ok: true })
    expect(state.created[0]).toMatchObject({ provider: "acp:lfm2-5-8b-qwen-code", model: null })
  })

  it("routes a task to Codex with the effort as the model suffix, and Claude with a stored effort", async () => {
    expect(await create({ provider: "codex", model: "gpt-6-luna", effort: "high" })).toMatchObject({ ok: true })
    expect(state.created[0]).toMatchObject({ provider: "codex", model: "gpt-6-luna[high]", effort: "high" })
    expect(await create({ provider: "claude-code", model: "sonnet", effort: "xhigh", idempotencyKey: "second" })).toMatchObject({ ok: true })
    expect(state.created[1]).toMatchObject({ provider: "claude-code", model: "sonnet", effort: "xhigh" })
  })

  it("refuses an unknown provider, model or effort with the valid values and creates nothing", async () => {
    const provider = await create({ provider: "gemini" }) as any
    expect(provider.ok).toBe(false)
    expect(provider.error).toContain("Valid providers: claude-code, codex, kimi, acp:lfm2-5-8b-qwen-code, acp:local-qwen38")
    const model = await create({ provider: "claude-code", model: "opus-4" }) as any
    expect(model.ok).toBe(false)
    expect(model.error).toMatch(/Unknown model "opus-4" for claude-code\. Did you mean "opus"\? Valid models: opus, sonnet/)
    const local = await create({ provider: "acp:local-qwen38", model: "llama-70b" }) as any
    expect(local.error).toContain("Valid models: qwen3.6-27b")
    const effort = await create({ provider: "kimi", effort: "max" }) as any
    expect(effort.error).toContain("lists no effort levels for its default model")
    expect(state.created).toEqual([])
  })

  it("uses the owner's Settings default for new project tasks when provider is omitted", async () => {
    state.configured = { provider: "acp:local-qwen38", modelId: "qwen3.6-27b" }
    const result = await create({}) as any
    expect(result.engine).toContain("owner's default")
    expect(state.created[0]).toMatchObject({ provider: "acp:local-qwen38", model: "qwen3.6-27b" })
  })

  it("says a task fell back to this main chat's engine when Settings has no available default", async () => {
    state.configured = null
    const result = await create({}) as any
    expect(result.engine).toContain("claude-code/opus")
    expect(result.engine).toContain("this main chat's own engine")
    expect(result.engine).not.toContain("owner's default")
    expect(state.created[0]).toMatchObject({ provider: "claude-code", model: "opus" })
  })

  it("a full Claude id accepted by create is the model the runner's first turn keeps", async () => {
    for (const [index, model] of ["claude-sonnet-5-5", "claude-haiku-5-5"].entries()) {
      const result = await create({ provider: "claude-code", model, effort: "medium", idempotencyKey: `full-${index}` }) as any
      expect(result).toMatchObject({ ok: true, engine: `claude-code/${model} · effort medium` })
      expect(state.created[index]).toMatchObject({ provider: "claude-code", model, effort: "medium" })
      // ProjectTaskRunner.validateModel → ensureTaskModel before every turn: same catalog, same answer.
      const check = await checkTaskModel("claude-code", state.created[index].model, async () => state.catalog)
      expect(check).toMatchObject({ status: "unchecked", model })
    }
  })

  it("never swaps the model when the catalog cannot answer", async () => {
    state.catalogFails = true
    const result = await create({ provider: "codex", model: "gpt-6-luna[high]" }) as any
    expect(result.ok).toBe(true)
    expect(result.notes[0]).toContain("could not be read")
    expect(state.created[0]).toMatchObject({ provider: "codex", model: "gpt-6-luna[high]" })
  })
})

/** Settings → Модели → «Новые задачи в проектах»: a task runs as a chat with the same choice does. */
describe("the Settings choice for new project tasks", () => {
  const five = ["low", "medium", "high", "xhigh", "max"]
  beforeEach(() => {
    state.catalog = {
      providers: [
        entry({ id: "claude-code", label: "Claude Code", models: [
          { id: "sonnet", name: "sonnet", efforts: five, ultra: "fanout" },
          { id: "opus", name: "opus", efforts: five, ultra: "native" },
          { id: "haiku", name: "haiku", efforts: ["off", "on"] },
        ] }),
        entry({ id: "codex", label: "Codex", defaultModelId: "gpt-6-luna[medium]",
          models: ["medium", "ultra"].map(effort => ({ id: `gpt-6-luna[${effort}]`, name: "Luna" }))
            .concat(["medium", "high"].map(effort => ({ id: `gpt-5.6-terra[${effort}]`, name: "Terra" }))) }),
        entry({ id: "kimi", label: "Kimi", modelSource: "configured", allowsCustomModel: true, ownDefaultModelId: "kimi-code/k3",
          models: [{ id: "kimi-code/k3", name: "K3", efforts: ["low", "high", "max"], ultra: "fanout" }] }),
      ],
    }
  })

  it("maps a resolved choice onto a task effort", () => {
    expect(settingsTaskEffort("claude-code", { modelId: "sonnet", reasoning: { level: "low", ultra: true } })).toBe("ultra:low")
    expect(settingsTaskEffort("claude-code", { modelId: "opus", reasoning: { level: null, ultra: true } })).toBe("ultra")
    expect(settingsTaskEffort("claude-code", { modelId: "opus", reasoning: { level: "xhigh", ultra: false } })).toBe("xhigh")
    expect(settingsTaskEffort("claude-code", { modelId: "claude-haiku-4-5", maxThinkingTokens: 32_000 })).toBe("high")
    // Codex: a level and its own [ultra] travel in the id; only a fan-out is an effort.
    expect(settingsTaskEffort("codex", { modelId: "gpt-6-luna[high]", reasoning: { level: "high", ultra: false } })).toBeNull()
    expect(settingsTaskEffort("codex", { modelId: "gpt-6-luna[ultra]", reasoning: { level: null, ultra: true } })).toBeNull()
    expect(settingsTaskEffort("codex", { modelId: "gpt-5.6-terra[high]", reasoning: { level: "high", ultra: true } })).toBe("ultra")
    expect(settingsTaskEffort("kimi", { modelId: "kimi-code/k3", reasoning: { level: "max", ultra: false } })).toBe("max")
    expect(settingsTaskEffort("kimi", { modelId: null, reasoning: { level: "low", ultra: true } })).toBe("ultra:low")
    expect(settingsTaskEffort("kimi", { modelId: null })).toBeNull()
  })

  it("1: «Ультракод · Низкий» on Sonnet creates the task at low + ultra, not at the deepest level", async () => {
    state.configured = { provider: "claude-code", modelId: "sonnet", reasoning: { level: "low", ultra: true } }
    const result = await create({}) as any
    expect(result).toMatchObject({ ok: true, engine: expect.stringContaining("claude-code/sonnet · effort ultra:low") })
    expect(state.created[0]).toMatchObject({ provider: "claude-code", model: "sonnet", effort: "ultra:low" })
    // A native-ultracode model keeps the level too (was: effort "ultra" = xhigh).
    state.configured = { provider: "claude-code", modelId: "opus", reasoning: { level: "high", ultra: true } }
    await create({ idempotencyKey: "native" })
    expect(state.created[1]).toMatchObject({ model: "opus", effort: "ultra:high" })
    // The orchestrator's own effort still wins over the Settings one.
    await create({ effort: "medium", idempotencyKey: "own" })
    expect(state.created[2]).toMatchObject({ model: "opus", effort: "medium" })
  })

  it("2: «Ультракод» on a Codex model without [ultra] creates a fan-out task and says so (was: plain [high], no note)", async () => {
    state.configured = { provider: "codex", modelId: "gpt-5.6-terra[high]", reasoning: { level: "high", ultra: true } }
    const result = await create({}) as any
    expect(state.created[0]).toMatchObject({ provider: "codex", model: "gpt-5.6-terra[high]", effort: "ultra" })
    expect(result.notes.join(" ")).toContain("fan the work out over Task subagents")
    // The provider's own [ultra] id stays as it is.
    state.configured = { provider: "codex", modelId: "gpt-6-luna[ultra]", reasoning: { level: null, ultra: true } }
    const native = await create({ idempotencyKey: "native" }) as any
    expect(state.created[1]).toMatchObject({ provider: "codex", model: "gpt-6-luna[ultra]", effort: "ultra" })
    expect(native.notes).toBeUndefined()
  })

  it("5: a Kimi level chosen in Settings is the task's effort; one the model lost is said, not silently dropped", async () => {
    state.configured = { provider: "kimi", modelId: "kimi-code/k3", reasoning: { level: "max", ultra: false } }
    await create({})
    expect(state.created[0]).toMatchObject({ provider: "kimi", model: "kimi-code/k3", effort: "max" })
    // «Модель по умолчанию» with a level: checked against Kimi's default model, the model stays unnamed.
    state.configured = { provider: "kimi", modelId: null, reasoning: { level: "low", ultra: true } }
    await create({ idempotencyKey: "default" })
    expect(state.created[1]).toMatchObject({ provider: "kimi", model: null, effort: "ultra:low" })
    state.configured = { provider: "kimi", modelId: "kimi-code/k3", reasoning: { level: "xhigh", ultra: false } }
    const lost = await create({ idempotencyKey: "lost" }) as any
    expect(state.created[2]).toMatchObject({ model: "kimi-code/k3", effort: null })
    expect(lost.notes.join(" ")).toContain('The Settings level "xhigh" is not offered')
  })

  it("3: a [level] suffix on a Claude model never reaches the task as its model, with or without the catalog", async () => {
    const result = await create({ provider: "claude-code", model: "opus[high]" }) as any
    expect(state.created[0]).toMatchObject({ provider: "claude-code", model: "opus", effort: "high" })
    expect(result.notes[0]).toContain('read as model "opus" with effort "high"')
    await create({ provider: "claude-code", model: "opus[high]", effort: "low", idempotencyKey: "two" })
    expect(state.created[1]).toMatchObject({ model: "opus", effort: "low" })
    // Discovery timed out: still not stored as the model.
    state.catalogFails = true
    const unchecked = await create({ provider: "claude-code", model: "opus[xhigh]", idempotencyKey: "three" }) as any
    expect(state.created[2]).toMatchObject({ model: "opus", effort: "xhigh" })
    expect(unchecked.notes.join(" ")).toContain('read as model "opus" with effort "xhigh"')
  })
})

describe("project_tasks action=create from a Hub turn", () => {
  const fromHub = (hubEngine: { provider: string; model: string | null }, input: Record<string, unknown> = {}) =>
    runProjectTasksTool({ action: "create", title: "Rename helpers", objective: "Rename the helpers", ...input }, { ...context, hubEngine }) as Promise<any>

  it("runs on the project's main agent engine when neither the task nor Settings names one, and says so", async () => {
    const result = await fromHub({ provider: "kimi", model: null })
    expect(result.ok).toBe(true)
    expect(state.created[0]).toMatchObject({ provider: "claude-code", model: "opus" })
    expect(result.notes.join(" ")).toContain("project's main agent engine (claude-code / opus), not on the Hub's own (kimi)")
  })

  it("a Hub on a small local model does not drag the task onto it while the project has a main engine", async () => {
    const result = await fromHub({ provider: "openai:qwen38", model: "qwen3.6-27b" })
    expect(state.created[0]).toMatchObject({ provider: "claude-code", model: "opus" })
    expect(result.notes.join(" ")).not.toContain("coding-agent wrapper")
  })

  it("falls back to the Hub's engine when the main engine cannot take the work now", async () => {
    state.catalog.providers.find((item: any) => item.id === "claude-code").available = false
    const result = await fromHub({ provider: "kimi", model: null })
    expect(result.ok).toBe(true)
    expect(state.created[0]).toMatchObject({ provider: "kimi" })
  })

  it("inherits the Hub's engine when the project has no main engine yet", async () => {
    state.main = null
    await fromHub({ provider: "kimi", model: null })
    expect(state.created[0]).toMatchObject({ provider: "kimi" })
  })

  it("with no main engine, a Hub on a local model connection runs the task on its coding-agent wrapper and says so", async () => {
    state.main = null
    const result = await fromHub({ provider: "openai:qwen38", model: "qwen3.6-27b" })
    expect(state.created[0]).toMatchObject({ provider: "acp:local-qwen38" })
    expect(result.notes.join(" ")).toContain("coding-agent wrapper acp:local-qwen38")
  })

  it("with no main engine, a Hub engine that cannot run tasks is reported in the notes, never silently replaced", async () => {
    state.main = null
    const result = await fromHub({ provider: "openai:abc", model: null })
    expect(result.ok).toBe(true)
    expect(result.notes.join(" ")).toContain("openai:abc, which cannot run project tasks")
  })

  it("an explicit provider and the Settings default outrank the Hub's engine", async () => {
    await fromHub({ provider: "kimi", model: null }, { provider: "codex", idempotencyKey: "a" })
    expect(state.created[0]).toMatchObject({ provider: "codex" })
    state.configured = { provider: "acp:local-qwen38", modelId: "qwen3.6-27b" }
    await fromHub({ provider: "kimi", model: null }, { idempotencyKey: "b" })
    expect(state.created[1]).toMatchObject({ provider: "acp:local-qwen38" })
  })
})
