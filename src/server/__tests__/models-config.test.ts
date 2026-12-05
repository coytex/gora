/**
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs run src/server/__tests__/models-config.test.ts
 */
import Database from "better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../main/lib/db/migrate"
import { describe, expect, it } from "vitest"
import { describeEffective, effectiveModels, ModelsConfigConflictError, projectCatalog, readModelsConfig, writeModelsConfig } from "../../main/lib/models/config"
import { listLocalChatProviders } from "../../main/lib/models/local-providers"
import { discoverOpenAICompatibleModels } from "../../main/lib/openai-compatible/config"
import { adaptChoiceToPurpose, choiceLabel, effectiveChoice, EMPTY_MODELS_CONFIG, localModels, modelBlurb, modelVariantLabel, groupModels, modelDisplayName, parseModelVariant, resolveModelChoice, variantFor, type ModelsConfig } from "../../shared/model-config"
import type { SubagentCatalogEntry } from "../../shared/subagent-selection"
import { withLocale } from "../../main/lib/i18n"

describe("model ids and names", () => {
  it("parses every effort encoding", () => {
    expect(parseModelVariant("gpt-6-luna[xhigh]")).toMatchObject({ base: "gpt-6-luna", effort: "xhigh" })
    expect(parseModelVariant("gpt-5.3-codex/high")).toMatchObject({ base: "gpt-5.3-codex", effort: "high" })
    expect(parseModelVariant("claude-4.6-sonnet[effort=high,thinking=true]")).toMatchObject({ base: "claude-4.6-sonnet", effort: "high", thinking: true })
    expect(parseModelVariant("default[]")).toMatchObject({ base: "default", effort: null })
  })

  it("never shows raw ids", () => {
    expect(modelDisplayName("gpt-6-luna[xhigh]")).toBe("GPT-6 Luna")
    expect(modelDisplayName("claude-opus-5-5")).toBe("Claude Opus 5.5")
    expect(modelDisplayName("kimi-k2-0905-preview")).toBe("Kimi K2 0905 Preview")
    expect(modelDisplayName("gpt-5.3-codex/high")).toBe("GPT-5.3 Codex")
    expect(modelDisplayName("opus")).toBe("Claude Opus")
    expect(modelDisplayName("default[]")).toBe("Авто")
    expect(modelDisplayName("sonnet", "Sonnet 5.5")).toBe("Claude Sonnet 5.5")
    expect(choiceLabel({ provider: "codex", model: "gpt-6-luna", effort: "deep" })).toBe("GPT-6 Luna · Глубоко")
    expect(modelVariantLabel("gpt-6-luna[xhigh]")).toBe("GPT-6 Luna · Глубоко")
    expect(modelVariantLabel("gpt-6-luna[low]")).toBe("GPT-6 Luna · Быстро")
    expect(modelVariantLabel("opus")).toBe("Claude Opus")
  })

  it("provider labels keep the family; every model has a real blurb", () => {
    expect(modelDisplayName("gpt-6-luna", "6 Luna")).toBe("GPT-6 Luna")
    expect(modelDisplayName("gpt-6.1-sol", "6.1 Sol")).toBe("GPT-6.1 Sol")
    expect(modelDisplayName("gpt-6-luna", "GPT-6 Luna")).toBe("GPT-6 Luna")
    expect(modelDisplayName("opus", "Opus 4.6")).toBe("Claude Opus 4.6")
    expect(modelDisplayName("fable")).toBe("Claude Fable")
    for (const id of ["fable", "opus", "sonnet", "haiku", "gpt-6-luna", "gpt-6.1-sol", "gpt-5.3-codex", "composer-1", "kimi-k2", "something-new"]) {
      expect(modelBlurb(id)).not.toBe("Модель провайдера")
    }
  })

  it("picks the variant for an effort", () => {
    const ids = ["gpt-6-luna[low]", "gpt-6-luna[medium]", "gpt-6-luna[xhigh]", "opus"]
    expect(variantFor("gpt-6-luna", "fast", ids)).toBe("gpt-6-luna[low]")
    expect(variantFor("gpt-6-luna", "normal", ids)).toBe("gpt-6-luna[medium]")
    expect(variantFor("gpt-6-luna", "deep", ids)).toBe("gpt-6-luna[xhigh]")
    expect(variantFor("opus", "deep", ids)).toBe("opus")
    const grouped = groupModels(ids.map((id) => ({ id, name: id })))
    expect(grouped.map((m) => m.id)).toEqual(["gpt-6-luna", "opus"])
    const catalog = { providers: [{ id: "codex", label: "Codex", available: true, reason: null, models: grouped, purposes: [] }] }
    expect(resolveModelChoice({ provider: "codex", model: "gpt-6-luna", effort: "deep" }, catalog)).toEqual({ provider: "codex", modelId: "gpt-6-luna[xhigh]", reasoning: { level: "xhigh", ultra: false } })
    expect(resolveModelChoice({ provider: "claude-code", model: "opus", effort: "deep" }, null)).toEqual({ provider: "claude-code", modelId: "opus", maxThinkingTokens: 32000, reasoning: { level: "xhigh", ultra: false } })
  })

  it("catalog: unavailable providers carry a Russian reason; analytics runs on Claude, Kimi and Codex only", () => {
    const catalog = projectCatalog([
      entry("claude-code", { models: [{ id: "opus", name: "Opus" }] }),
      entry("codex", { configured: false, available: false, detail: "Codex is not connected", modelSource: "unavailable" }),
      entry("kimi", { modelSource: "configured" }),
      entry("cursor"), entry("opencode"), entry("acp:gemini", { modelSource: "configured" }),
    ])
    const byId = Object.fromEntries(catalog.providers.map((p) => [p.id, p]))
    expect(byId["claude-code"]).toMatchObject({ available: true, reason: null, purposes: ["hub", "tasks", "voice", "oneshot"] })
    expect(byId.codex).toMatchObject({ available: false, reason: "Не подключён — подключите в «Подключения»", reasonCode: "not-connected", purposes: ["hub", "tasks", "voice", "oneshot"] })
    expect(byId.kimi.purposes).toEqual(["hub", "tasks", "voice", "oneshot"])
    for (const id of ["cursor", "opencode", "acp:gemini"]) expect(byId[id].purposes).toEqual(["hub", "tasks", "voice"])
  })

  it("each reason comes with a stable code; the text is in the interface language (Russian unchanged)", () => {
    const entries = [
      entry("codex", { configured: false, available: false, detail: "Codex is not connected" }),
      entry("kimi", { available: false, detail: "Model discovery timed out" }),
      entry("cursor", { available: false, detail: "No supported models" }),
      entry("opencode", { available: false, detail: "Something else" }),
    ]
    const local = [
      { id: "openai:down" as const, name: "Down", defaultModel: null, models: [], ok: false, reasonCode: "server-down" as const },
      { id: "openai:empty" as const, name: "Empty", defaultModel: null, models: [], ok: false },
      { id: "openai:off" as const, name: "Off", defaultModel: "x", models: ["x"], ok: false, disabled: true },
    ]
    const rows = (catalog: ReturnType<typeof projectCatalog>) => catalog.providers.map((p) => [p.id, p.reasonCode, p.reason])
    expect(rows(projectCatalog(entries, local))).toEqual([
      ["codex", "not-connected", "Не подключён — подключите в «Подключения»"],
      ["kimi", "not-responding", "Не отвечает — список моделей не получен, переподключите"],
      ["cursor", "unsupported", "Не поддерживается для чатов"],
      ["opencode", "unavailable", "Недоступен сейчас"],
      ["openai:down", "server-down", "Не отвечает — сервер недоступен, проверьте, что он запущен"],
      ["openai:empty", "not-responding", "Не отвечает — список моделей не получен, переподключите"],
      ["openai:off", "disabled", "Выключено в «Подключения» — включите его там"],
    ])
    expect(rows(withLocale("en", () => projectCatalog(entries, local)))).toEqual([
      ["codex", "not-connected", "Not connected — connect it in “Connections”"],
      ["kimi", "not-responding", "Not responding — couldn't get the model list, reconnect"],
      ["cursor", "unsupported", "Not supported for chats"],
      ["opencode", "unavailable", "Unavailable right now"],
      ["openai:down", "server-down", "Not responding — the server is unavailable, check that it's running"],
      ["openai:empty", "not-responding", "Not responding — couldn't get the model list, reconnect"],
      ["openai:off", "disabled", "Turned off in “Connections” — turn it on there"],
    ])
  })
})

const entry = (id: string, over: Partial<SubagentCatalogEntry> = {}): SubagentCatalogEntry => ({
  id, label: id, codingSubagentSupported: true, configured: true, available: true, detail: null, modelSource: "runtime",
  models: [], supportsProviderDefault: true, defaultModelId: null, allowsCustomModel: false, stale: false, ...over,
})
const unsupportedLocal = (id: string, configured = true): SubagentCatalogEntry => entry(id, {
  codingSubagentSupported: false, configured, available: false, modelSource: "unsupported", detail: "This chat endpoint supports coordination tools…",
})

describe("local connections in the catalog", () => {
  it("replace the subagent entry: chat, voice and analytics, the exact default model, ids kept whole", () => {
    const catalog = projectCatalog([entry("claude-code"), unsupportedLocal("openai:lfm")], [
      { id: "openai:lfm", name: "Мой сервер", defaultModel: "lfm2-8b", models: ["lfm2-8b", "qwen/high", "org/model:q4[x]"], ok: true },
    ])
    const locals = catalog.providers.filter((p) => p.id === "openai:lfm")
    expect(locals).toHaveLength(1)
    expect(locals[0]).toMatchObject({ label: "Мой сервер", available: true, reason: null, kind: "local", defaultModel: "lfm2-8b", purposes: ["hub", "voice", "oneshot"] })
    // An id ending in /high or [x] is a name here, not an effort variant.
    expect(locals[0].models.map((m) => m.id)).toEqual(["lfm2-8b", "qwen/high", "org/model:q4[x]"])
    expect(locals[0].models[1].variants).toEqual({ fast: "qwen/high", normal: "qwen/high", deep: "qwen/high" })
    expect(locals[0].purposes).not.toContain("tasks")
  })

  it("a connection that did not answer is unavailable with the reason; a disabled one is listed as switched off", async () => {
    const catalog = projectCatalog([unsupportedLocal("openai:down"), unsupportedLocal("openai:off", false)], [
      { id: "openai:down", name: "Сервер", defaultModel: null, models: [], ok: false },
    ])
    expect(catalog.providers.map((p) => p.id)).toEqual(["openai:down"])
    expect(catalog.providers[0]).toMatchObject({ available: false, reason: "Не отвечает — список моделей не получен, переподключите" })

    const conn = (id: string, enabled: boolean, models: string[] = [], defaultModel: string | null = null) =>
      ({ id: id as `openai:${string}`, name: id, baseUrl: "http://127.0.0.1:1", apiKey: "", enabled, models, defaultModel })
    const asked: string[] = []
    const listed = await listLocalChatProviders({
      connections: async () => [conn("openai:a", true, [], "chosen"), conn("openai:b", false, ["saved-b"]), conn("openai:c", true)],
      discover: async (c) => {
        asked.push(c.id)
        if (c.id === "openai:c") throw new Error("Unable to discover models")
        return { models: [{ id: "remote-1", name: "remote-1" }], source: "remote" as const }
      },
    })
    expect(asked).toEqual(["openai:a", "openai:c"])
    expect(listed).toEqual([
      { id: "openai:a", name: "openai:a", defaultModel: "chosen", models: ["chosen", "remote-1"], ok: true },
      { id: "openai:b", name: "openai:b", defaultModel: "saved-b", models: ["saved-b"], ok: false, disabled: true, reason: "Выключено в «Подключения» — включите его там", reasonCode: "disabled" },
      { id: "openai:c", name: "openai:c", defaultModel: null, models: [], ok: false, reason: "Не отвечает — список моделей не получен, переподключите", reasonCode: "not-responding" },
    ])
  })

  it("a server that did not answer at all is unavailable even with saved model ids; a 404 on /models with saved ids is fine", async () => {
    const conn = { id: "openai:s" as const, name: "S", baseUrl: "http://127.0.0.1:1", apiKey: "", enabled: true, models: ["m1"], defaultModel: "m1" }
    const saved = { models: [{ id: "m1", name: "m1" }], source: "saved" as const, warning: "w" }
    const [down] = await listLocalChatProviders({ connections: async () => [conn], discover: async () => ({ ...saved, unreachable: true }) })
    expect(down).toMatchObject({ ok: false, reason: "Не отвечает — сервер недоступен, проверьте, что он запущен", reasonCode: "server-down", models: ["m1"] })
    const [noList] = await listLocalChatProviders({ connections: async () => [conn], discover: async () => saved })
    expect(noList).toMatchObject({ ok: true, models: ["m1"] })
    expect(noList.reason).toBeUndefined()

    const catalog = projectCatalog([], [down, { id: "openai:off", name: "Off", defaultModel: "x", models: ["x"], ok: false, disabled: true, reason: "Выключено в «Подключения» — включите его там" }])
    expect(catalog.providers.map((p) => [p.id, p.available, p.reason])).toEqual([
      ["openai:s", false, "Не отвечает — сервер недоступен, проверьте, что он запущен"],
      ["openai:off", false, "Выключено в «Подключения» — включите его там"],
    ])
    // A choice pointing at a switched-off connection says so, not «не установлен».
    const off = describeEffective({ ...EMPTY_MODELS_CONFIG, purposes: { hub: { provider: "openai:off", model: null, effort: "normal" } } }, catalog)
    expect(off.hub).toMatchObject({ usable: false, reason: "Выключено в «Подключения» — включите его там", fallback: "модель, выбранная в чате" })
  })

  it("discovery tells a down server from one without a model list", async () => {
    const provider = { id: "openai:s" as const, name: "S", baseUrl: "http://127.0.0.1:1", apiKey: "", enabled: true, models: ["m1"], defaultModel: null }
    const refused = await discoverOpenAICompatibleModels(provider, (async () => { throw new TypeError("fetch failed") }) as typeof fetch)
    expect(refused).toMatchObject({ source: "saved", unreachable: true })
    const notFound = await discoverOpenAICompatibleModels(provider, (async () => new Response("nope", { status: 404 })) as typeof fetch)
    expect(notFound.source).toBe("saved")
    expect(notFound.unreachable).toBeUndefined()
    let signal: AbortSignal | undefined
    await discoverOpenAICompatibleModels(provider, (async (_u: unknown, init?: RequestInit) => { signal = init?.signal ?? undefined; throw new Error("x") }) as typeof fetch, { timeoutMs: 1500 })
    expect(signal).toBeDefined()
  })


  it("marks a local model whose tool-call smoke test failed «без инструментов»", () => {
    const local = [{ id: "openai:lfm", name: "L", defaultModel: "a", models: ["a", "b"], ok: true }] as any
    const catalog = projectCatalog([], local, [{ providerId: "openai:lfm", model: "b" }])
    expect(catalog.providers[0]!.models.map((m) => m.name)).toEqual(["a", "b (без инструментов)"])
    expect(catalog.providers[0]!.models.map((m) => m.id)).toEqual(["a", "b"])
  })

  it("a choice without a model runs the connection's default model; other providers are unchanged", () => {
    const catalog = projectCatalog([entry("kimi", { modelSource: "configured" })], [{ id: "openai:lfm", name: "L", defaultModel: "lfm2-8b", models: ["lfm2-8b"], ok: true }])
    expect(resolveModelChoice({ provider: "openai:lfm", model: null, effort: "fast" }, catalog)).toEqual({ provider: "openai:lfm", modelId: "lfm2-8b" })
    expect(resolveModelChoice({ provider: "openai:lfm", model: "other", effort: "deep" }, catalog)).toEqual({ provider: "openai:lfm", modelId: "other" })
    expect(resolveModelChoice({ provider: "kimi", model: null, effort: "fast" }, catalog)).toEqual({ provider: "kimi", modelId: null })
    expect(localModels([" a ", "a", ""])).toEqual([{ id: "a", name: "a", blurb: "Локальная модель на вашем сервере", variants: { fast: "a", normal: "a", deep: "a" } }])
  })

  it("describeEffective: a local default can't take project tasks — the reason and what runs instead", () => {
    const catalog = projectCatalog([entry("claude-code"), entry("kimi", { modelSource: "configured" }), entry("cursor")], [{ id: "openai:lfm", name: "L", defaultModel: "lfm2-8b", models: ["lfm2-8b"], ok: true }])
    const config: ModelsConfig = { ...EMPTY_MODELS_CONFIG, default: { provider: "kimi", model: null, effort: "normal" }, purposes: { hub: { provider: "openai:lfm", model: null, effort: "normal" } } }
    const owner = describeEffective(config, catalog)
    expect(owner.hub).toMatchObject({ source: "purpose", usable: true, reason: null, fallback: null })
    expect(owner.tasks).toMatchObject({ source: "default", usable: true })
    expect(owner.oneshot).toMatchObject({ source: "default", usable: true, choice: { provider: "kimi" } })

    const local = describeEffective({ ...EMPTY_MODELS_CONFIG, default: { provider: "openai:lfm", model: null, effort: "normal" }, purposes: {} }, catalog)
    expect(local.tasks).toMatchObject({ usable: false, reason: "Локальная модель не работает с файлами и командами проекта" })
    expect(local.tasks.fallback).toMatch(/модель чата проекта/)
    expect(local.oneshot.usable).toBe(true)

    const cursor = describeEffective({ ...EMPTY_MODELS_CONFIG, purposes: { oneshot: { provider: "cursor", model: null, effort: "fast" } } }, catalog)
    expect(cursor.oneshot).toMatchObject({ usable: false, fallback: "Claude" })
    expect(cursor.oneshot.reason).not.toMatch(/только на Claude/)
    expect(describeEffective(config, null).tasks).toMatchObject({ usable: true, reason: null, fallback: null })
  })
})

describe("a local model stored under its other id", () => {
  const catalog = () => projectCatalog([entry("claude-code"), entry("acp:local-e75c", { configured: true })], [{ id: "openai:E75C", name: "L", defaultModel: "qwen-a", models: ["qwen-a", "qwen-b"], ok: true }])
  it("acp:local-… as the default is served by its openai: twin for the assistant, and the reverse for tasks", () => {
    const c = catalog()
    const forHub = adaptChoiceToPurpose(c, { provider: "acp:local-e75c", model: "qwen-b", effort: "normal" }, "hub")
    expect(forHub).toEqual({ choice: { provider: "openai:E75C", model: "qwen-b", effort: "normal" }, mappedFrom: "acp:local-e75c" })
    // A model the twin doesn't list: the twin's own default.
    expect(adaptChoiceToPurpose(c, { provider: "acp:local-e75c", model: "gone", effort: "fast" }, "oneshot").choice).toMatchObject({ provider: "openai:E75C", model: null })
    expect(adaptChoiceToPurpose(c, { provider: "openai:E75C", model: "qwen-a", effort: "normal" }, "tasks").choice.provider).toBe("acp:local-e75c")
    // Served as it is, no twin, or no catalog: unchanged.
    const own = { provider: "acp:local-e75c", model: null, effort: "normal" as const }
    expect(adaptChoiceToPurpose(c, own, "tasks")).toEqual({ choice: own, mappedFrom: null })
    const lone = { provider: "acp:local-zzz", model: null, effort: "normal" as const }
    expect(adaptChoiceToPurpose(c, lone, "hub").mappedFrom).toBeNull()
    expect(adaptChoiceToPurpose(null, own, "hub").mappedFrom).toBeNull()
  })
  it("describeEffective reports the default as usable for the assistant instead of ignoring it, without touching the config", () => {
    const config: ModelsConfig = { ...EMPTY_MODELS_CONFIG, default: { provider: "acp:local-e75c", model: "qwen-a", effort: "normal" }, purposes: {} }
    const described = describeEffective(config, catalog())
    expect(described.hub).toMatchObject({ usable: true, choice: { provider: "openai:E75C", model: "qwen-a" } })
    expect(described.tasks).toMatchObject({ usable: true, choice: { provider: "acp:local-e75c" } })
    expect(config.default?.provider).toBe("acp:local-e75c")
  })
})

describe("store", () => {
  it("unset = legacy; default, overrides and reset; stale revisions are refused", () => {
    const sqlite = new Database(":memory:")
    migrateDatabase(sqlite, REPO_MIGRATIONS_DIR)
    expect(effectiveModels(readModelsConfig(sqlite)).hub).toEqual({ choice: null, source: "legacy" })
    // Voice never set: the server's fast built-in choice (an owner default or override wins).
    expect(effectiveModels(readModelsConfig(sqlite)).voice).toEqual({ choice: { provider: "claude-code", model: "haiku", effort: "fast" }, source: "builtin" })
    const opus = { provider: "claude-code", model: "opus", effort: "normal" as const }
    const haiku = { provider: "claude-code", model: "haiku", effort: "fast" as const }
    let config = writeModelsConfig({ baseRevision: 0, default: opus, purposes: { voice: haiku } }, sqlite)
    expect(config.revision).toBe(1)
    expect(effectiveChoice(config, "voice")).toEqual({ choice: haiku, source: "purpose" })
    expect(effectiveChoice(config, "tasks")).toEqual({ choice: opus, source: "default" })
    expect(() => writeModelsConfig({ baseRevision: 0, default: null }, sqlite)).toThrow(ModelsConfigConflictError)
    config = writeModelsConfig({ baseRevision: 1, purposes: { voice: null } }, sqlite)
    expect(effectiveChoice(config, "voice").source).toBe("default")
    expect(readModelsConfig(sqlite)).toMatchObject({ default: opus, purposes: {}, revision: 2 })
  })
})
