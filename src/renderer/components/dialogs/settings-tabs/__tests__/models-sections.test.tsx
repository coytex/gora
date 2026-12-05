import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const calls = vi.hoisted(() => ({ queries: [] as string[], mutations: [] as string[], results: {} as Record<string, Record<string, unknown>>, hooks: null as null | { states: unknown[]; index: number } }))
// A tiny hook driver exercises real async form handlers without a DOM dependency.
// Normal SSR tests keep React's real hooks; only explicitly driven components use it.
// Components are invoked directly here (no React renderer), so the language hook must not use React context: serve Russian.
vi.mock("../../../../lib/i18n", async () => {
  const { catalogs } = await import("../../../../../shared/i18n/catalogs")
  const { createTranslator } = await import("../../../../../shared/i18n")
  const translateIn = createTranslator(catalogs)
  const translate = (key: string, params?: Record<string, string | number | null | undefined>) => translateIn("ru", key, params)
  return { translate, useT: () => translate }
})
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react")
  return { ...actual,
    useState: (initial: unknown) => {
      const hooks = calls.hooks
      if (!hooks) return actual.useState(initial)
      const index = hooks.index++
      if (!(index in hooks.states)) hooks.states[index] = typeof initial === "function" ? initial() : initial
      return [hooks.states[index], (next: unknown) => { hooks.states[index] = typeof next === "function" ? next(hooks.states[index]) : next }]
    },
    useEffect: (...args: Parameters<typeof actual.useEffect>) => { if (!calls.hooks) return actual.useEffect(...args) },
    useId: () => calls.hooks ? "driven-form" : actual.useId(),
  }
})
vi.mock("../../../../lib/atoms", async () => {
  const { atom } = await import("jotai")
  return {
    hiddenModelsAtom: atom([]), openaiApiKeyAtom: atom("sk-saved-owner-key"),
    claudeLoginModalConfigAtom: atom({}), agentsLoginModalOpenAtom: atom(false),
    agentsSettingsDialogActiveTabAtom: atom("providers"),
    normalizeCodexApiKey: (value: string) => value,
  }
})
vi.mock("../../../../features/agents/hooks/use-claude-models", () => ({
  useClaudeModels: () => ({ models: [{ id: "claude-model", name: "Claude", version: "4" }], loading: false }),
}))
vi.mock("../../../../features/agents/components/claude-model-catalog-status", () => ({ ClaudeModelCatalogStatus: () => null }))
vi.mock("../../../../features/agents/hooks/use-provider-availability", () => ({
  useProviderAvailability: () => ({ data: { providers: { codex: { available: true } }, customModel: { model: "saved-model", baseUrl: "https://old.example/v1" } } }),
}))
vi.mock("../../../../features/providers/runtime-copy", () => ({ useProviderCopy: () => ({ onServer: false }) }))
vi.mock("../../../../features/providers/providers-panel", () => ({ ProvidersPanel: () => <div>Подключения провайдеров</div> }))
vi.mock("../../../../lib/trpc", () => {
  const node = (path: string): unknown => new Proxy(() => {}, { get: (_, key) => {
    if (key === "useQuery") return () => {
      calls.queries.push(path)
      if (calls.results[path]) return { isLoading: false, refetch: vi.fn(), ...calls.results[path] }
      return { data: path === "providerConnect.listClaudeAccounts" ? [] : path === "voice.hasOpenAIKey" ? { hasKey: true } : {}, isLoading: false, refetch: vi.fn() }
    }
    if (key === "useMutation") return () => ({ mutate: () => calls.mutations.push(path), mutateAsync: async () => calls.mutations.push(path), isPending: Boolean(calls.results[path]?.isPending) })
    if (key === "useUtils") return () => node("")
    if (key === "invalidate") return typeof calls.results[path]?.invalidate === "function" ? calls.results[path].invalidate : async () => {}
    return node(path ? `${path}.${String(key)}` : String(key))
  } })
  return { trpc: node("") }
})

import { AgentsModelsTab, buildLegacyEndpointInput, buildVoiceKeyInput } from "../agents-models-tab"
import { buildAcpEnvironment, formatAcpArgs, parseAcpArgs } from "../agents-acp-agents-tab"
import { AgentsProvidersTab } from "../agents-providers-tab"
import { buildOpenAICompatibleInput } from "../../../../features/providers/openai-compatible-providers"
import type { PublicOpenAICompatibleProvider } from "../../../../../shared/openai-compatible"

const provider: PublicOpenAICompatibleProvider = {
  id: "openai:owner", name: "Owner", baseUrl: "https://old.example/v1", hasApiKey: true,
  models: ["model-a"], defaultModel: "model-a", enabled: true,
}
const draft = { name: provider.name, baseUrl: provider.baseUrl, apiKey: "", clearKey: false, modelsText: "model-a", defaultModel: "model-a", enabled: true }

beforeEach(() => { calls.queries.length = 0; calls.mutations.length = 0; calls.results = {}; calls.hooks = null })

describe("direct AI settings sections", () => {
  it("lists discovered Codex IDs in model visibility instead of a static catalogue", () => {
    calls.results["codex.models"] = { isSuccess: true, isFetching: false, data: { models: [{ id: "future/ultra", name: "Future Ultra" }], defaultModelId: "future/ultra" } }
    const html = renderToStaticMarkup(<AgentsModelsTab section="models" embedded />)
    expect(html).toContain("Future Ultra")
    expect(html).toContain("future/ultra")
    expect(html).not.toContain("Codex 5.3")
    expect(calls.mutations).toEqual([])
  })
  it("shows a discovery error without stale Codex visibility entries", () => {
    calls.results["codex.models"] = { isSuccess: false, isFetching: false, error: new Error("Account expired"), data: { models: [{ id: "old-account", name: "Old account" }] } }
    const html = renderToStaticMarkup(<AgentsModelsTab section="models" embedded />)
    expect(html).toContain("Account expired")
    expect(html).not.toContain("old-account")
    expect(html).toContain("Повторить")
    expect(calls.mutations).toEqual([])
  })

  it("shows model visibility without mounting account or voice queries", () => {
    const html = renderToStaticMarkup(<AgentsModelsTab section="models" embedded />)
    expect(html).toContain("Видимость моделей")
    expect(html).toContain("claude-model")
    expect(html).not.toContain("Whisper")
    expect(calls.queries).not.toContain("providerConnect.listClaudeAccounts")
    expect(calls.queries).not.toContain("voice.hasOpenAIKey")
    expect(calls.mutations).toEqual([])
  })
  it("opens voice input directly with a blank write-only field", () => {
    const html = renderToStaticMarkup(<AgentsModelsTab section="voice" embedded />)
    expect(html).toContain('aria-label="Голосовой ввод"')
    expect(html).toContain('type="password"')
    expect(html).toContain('value=""')
    expect(html).not.toContain("sk-saved-owner-key")
    expect(html).not.toContain("Видимость моделей")
    expect(calls.queries).not.toContain("providerConnect.listClaudeAccounts")
    expect(calls.mutations).toEqual([])
  })
  it("opens the legacy endpoint without an advanced disclosure", () => {
    const html = renderToStaticMarkup(<AgentsModelsTab section="endpoint" embedded />)
    expect(html).toContain("Дополнительный адрес API")
    expect(html).toContain("saved-model")
    expect(html).toContain("Сохранить подключение")
    expect(html).not.toContain("data-state=\"closed\"")
    expect(calls.queries).not.toContain("voice.hasOpenAIKey")
  })
  it("opens accounts independently and keeps connections separate", () => {
    const accounts = renderToStaticMarkup(<AgentsModelsTab section="accounts" embedded />)
    expect(accounts).toContain("Аккаунты Anthropic")
    expect(accounts).not.toContain("Whisper")
    const connections = renderToStaticMarkup(<AgentsProvidersTab embedded />)
    expect(connections).toContain("Подключения провайдеров")
    expect(connections).not.toContain("Видимость моделей")
    expect(connections).not.toContain("advanced")
  })
})

describe("write-only credential boundaries", () => {
  it("keeps a blank voice draft distinct from explicit key removal", () => {
    expect(buildVoiceKeyInput("   ")).toBeNull()
    expect(buildVoiceKeyInput("", true)).toEqual({ key: "" })
    expect(buildVoiceKeyInput(" sk-new-draft-key ")).toEqual({ key: "sk-new-draft-key" })
  })
  it("keeps blank stored ACP variables and removes only omitted rows", () => {
    expect(buildAcpEnvironment([{ key: "TOKEN", value: "", stored: true }], true)).toEqual({ TOKEN: "" })
    expect(buildAcpEnvironment([], true)).toEqual({})
    expect(buildAcpEnvironment([{ key: "TOKEN", value: "", stored: false }], false)).toEqual({})
  })
  it("keeps the saved legacy token only for the same endpoint", () => {
    expect(buildLegacyEndpointInput({ model: "next-model", baseUrl: provider.baseUrl, token: "" }, { model: "model-a", baseUrl: provider.baseUrl })).toEqual({ model: "next-model", baseUrl: provider.baseUrl })
    expect(() => buildLegacyEndpointInput({ model: "model-a", baseUrl: "https://new.example/v1", token: "" }, { model: "model-a", baseUrl: provider.baseUrl })).toThrow(/токен/i)
    expect(buildLegacyEndpointInput({ model: "model-a", baseUrl: "https://new.example/v1", token: "new-draft-token" }, { model: "model-a", baseUrl: provider.baseUrl })).toEqual({ model: "model-a", baseUrl: "https://new.example/v1", token: "new-draft-token" })
  })
  it("distinguishes keeping and explicitly removing a compatible API key", () => {
    expect(buildOpenAICompatibleInput(provider, draft)).not.toHaveProperty("apiKey")
    expect(buildOpenAICompatibleInput(provider, { ...draft, apiKey: "   " })).not.toHaveProperty("apiKey")
    expect(buildOpenAICompatibleInput(provider, { ...draft, clearKey: true })).toHaveProperty("apiKey", "")
  })
  it("blocks changed compatible endpoints until a fresh key or explicit removal", () => {
    expect(() => buildOpenAICompatibleInput(provider, { ...draft, baseUrl: "https://new.example/v1" })).toThrow(/ключ/i)
    expect(() => buildOpenAICompatibleInput(provider, { ...draft, baseUrl: "https://old.example/another" })).toThrow(/ключ/i)
    expect(buildOpenAICompatibleInput(provider, { ...draft, baseUrl: "https://new.example/v1", clearKey: true })).toHaveProperty("apiKey", "")
    expect(buildOpenAICompatibleInput(provider, { ...draft, baseUrl: "https://new.example/v1", apiKey: " fresh-key " })).toHaveProperty("apiKey", "fresh-key")
  })
})


describe("review regressions: cached query failures", () => {
  it("keeps cached provider child identities and their positions on a refetch error", async () => {
    const { ProvidersPanel } = await vi.importActual<typeof import("../../../../features/providers/providers-panel")>("../../../../features/providers/providers-panel")
    calls.results["providerConnect.overview"] = { data: { customAgents: [] } }
    const ready = ProvidersPanel({})
    calls.results["providerConnect.overview"] = { data: { customAgents: [] }, error: new Error("REFRESH_FAILED") }
    const failed = ProvidersPanel({})
    const cardSlots = (element: React.ReactElement) => {
      const children = (element.props as { children: React.ReactNode }).children
      return (Array.isArray(children) ? children : [children]).map((child, index) => ({ index, type: React.isValidElement(child) ? child.type : null })).filter(child => typeof child.type === "function")
    }
    // Cards own the key/model state. Keeping the same child types in the same slots
    // preserves that state during reconciliation after the overview fails.
    expect(cardSlots(ready)).toHaveLength(6)
    expect(cardSlots(failed)).toEqual(cardSlots(ready))
    const banner = React.Children.toArray((failed.props as { children: React.ReactNode }).children).find(child => React.isValidElement(child) && (child.props as { role?: string }).role === "alert")
    expect(banner).toBeDefined()
    expect(renderToStaticMarkup(banner)).toContain("REFRESH_FAILED")
  })
  it("shows an account-list failure rather than reporting an empty list", () => {
    calls.results["providerConnect.listClaudeAccounts"] = { data: undefined, error: new Error("LIST_FAILED") }
    const html = renderToStaticMarkup(<AgentsModelsTab section="accounts" embedded />)
    expect(html).toContain("Не удалось загрузить список аккаунтов")
    expect(html).toContain("LIST_FAILED")
    expect(html).toContain("Повторить")
    expect(html).not.toContain("Дополнительных аккаунтов пока нет")
  })
  it("retains cached account rows while marking an unknown active account", () => {
    calls.results["providerConnect.listClaudeAccounts"] = { data: [{ id: "owner", displayName: "Cached owner", email: null, connectedAt: null }], error: new Error("LIST_REFRESH_FAILED") }
    calls.results["providerConnect.activeClaudeAccount"] = { data: undefined, error: new Error("ACTIVE_FAILED") }
    const html = renderToStaticMarkup(<AgentsModelsTab section="accounts" embedded />)
    expect(html).toContain("Cached owner")
    expect(html).toContain("LIST_REFRESH_FAILED")
    expect(html).toContain("ACTIVE_FAILED")
    expect(html).toContain("Статус неизвестен")
    expect(html).not.toContain("Переключить")
  })
  it("labels the cached active account honestly after its refresh fails", () => {
    calls.results["providerConnect.listClaudeAccounts"] = { data: [{ id: "owner", displayName: "Cached owner", email: null, connectedAt: null }] }
    calls.results["providerConnect.activeClaudeAccount"] = { data: { id: "owner" }, error: new Error("ACTIVE_FAILED") }
    const html = renderToStaticMarkup(<AgentsModelsTab section="accounts" embedded />)
    expect(html).toContain("Cached owner")
    expect(html).toContain("ACTIVE_FAILED")
    expect(html).toContain("Был активен")
  })
})

describe("review regressions: lossless ACP arguments", () => {
  it.each([
    [[], "no arguments"],
    [["", "--label=a b"], "empty argument and spaces"],
    [["say \"hello\"", "it's", "C:\\agent\\run", "line\nvalue"], "quotes, slashes and whitespace"],
  ])("preserves %s through its editable representation (%s)", (args) => {
    expect(parseAcpArgs(formatAcpArgs(args as string[]))).toEqual(args)
  })
  it("rejects a malformed argument array before a mutation can run", () => {
    expect(() => parseAcpArgs('["unterminated]')).toThrow(/JSON/)
    expect(() => parseAcpArgs('["ok", 1]')).toThrow(/строк/)
  })
})


describe("review regressions: saving locks the complete edited form", () => {
  it("disables the voice key field and actions while a key save is pending", () => {
    calls.results["voice.setOpenAIKey"] = { isPending: true }
    const html = renderToStaticMarkup(<AgentsModelsTab section="voice" embedded />)
    const lockedForm = html.match(/<fieldset[^>]*disabled[^>]*>[\s\S]*?<\/fieldset>/)?.[0]
    expect(lockedForm).toBeDefined()
    expect(lockedForm).toContain('type="password"')
    expect(lockedForm).toContain("Сохранить ключ")
    expect(lockedForm).toContain("Удалить ключ")
  })
  it("disables Kimi model, URL and key together while its key save is pending", async () => {
    const { ProvidersPanel } = await vi.importActual<typeof import("../../../../features/providers/providers-panel")>("../../../../features/providers/providers-panel")
    calls.results["providerConnect.overview"] = { data: { customAgents: [], kimi: {
      apiKey: { model: "saved-kimi", baseUrl: "https://kimi.example/v1" },
      defaults: { model: "default-kimi", baseUrl: "https://kimi.example/v1" },
      installed: true, available: false, loggedIn: false, legacy: false,
    } } }
    calls.results["providerConnect.setKimiApiKey"] = { isPending: true }
    const panel = ProvidersPanel({})
    const kimi = React.Children.toArray((panel.props as { children: React.ReactNode }).children).find(child => React.isValidElement(child) && typeof child.type === "function" && child.type.name === "KimiCard")
    expect(kimi).toBeDefined()
    const html = renderToStaticMarkup(kimi)
    const lockedForm = html.match(/<fieldset[^>]*disabled[^>]*>[\s\S]*?<\/fieldset>/)?.[0]
    expect(lockedForm).toBeDefined()
    expect(lockedForm).toContain('type="password"')
    expect(lockedForm).toContain('aria-label="Модель Kimi"')
    expect(lockedForm).toContain('aria-label="Базовый URL Kimi"')
  })
})


function descendants(element: React.ReactNode): React.ReactElement<Record<string, any>>[] {
  if (!React.isValidElement<Record<string, any>>(element)) return []
  return [element, ...React.Children.toArray(element.props.children).flatMap(descendants)]
}
function drive(element: React.ReactElement) {
  const hooks = { states: [] as unknown[], index: 0 }
  return (props: unknown = element.props) => {
    hooks.index = 0; calls.hooks = hooks
    try { return (element.type as (props: unknown) => React.ReactElement)(props) }
    finally { calls.hooks = null }
  }
}
async function flushFormMicrotasks() { for (let index = 0; index < 12; index++) await Promise.resolve() }
function deferredFormStep() {
  let finish!: () => void
  const promise = new Promise<void>(resolve => { finish = resolve })
  return { promise, finish }
}
async function actualProviderChild(name: string, data: Record<string, unknown>) {
  const { ProvidersPanel } = await vi.importActual<typeof import("../../../../features/providers/providers-panel")>("../../../../features/providers/providers-panel")
  calls.results["providerConnect.overview"] = { ...calls.results["providerConnect.overview"], data: { customAgents: [], ...data } }
  const panel = ProvidersPanel({})
  return descendants(panel).find(child => typeof child.type === "function" && child.type.name === name)!
}

describe("review regressions: saving remains locked through invalidation", () => {
  it.each(["save", "reset"])("keeps the legacy endpoint disabled during %s invalidation", async action => {
    const endpoint = descendants(AgentsModelsTab({ section: "endpoint" })).find(child => typeof child.type === "function")!
    const render = drive(endpoint)
    let tree = render()
    if (action === "save") {
      descendants(tree).find(child => child.props.value === "saved-model")!.props.onChange({ target: { value: "edited-model" } })
      tree = render()
    }
    const invalidation = deferredFormStep()
    calls.results["providers.status"] = { invalidate: () => invalidation.promise }
    const label = action === "save" ? "Сохранить подключение" : "Сбросить адрес и токен"
    descendants(tree).find(child => child.props.children === label)!.props.onClick()
    await flushFormMicrotasks()
    expect(calls.mutations).toContain(action === "save" ? "providers.setCustomModel" : "providers.clearCustomModel")
    expect(descendants(render()).find(child => child.type === "fieldset")!.props.disabled).toBe(true)
    invalidation.finish(); await flushFormMicrotasks()
    expect(descendants(render()).find(child => child.type === "fieldset")!.props.disabled).toBe(false)
  })
  it("keeps the shared write-only key field disabled while its async save callback finishes", async () => {
    const card = await actualProviderChild("OpenRouterCard", { openRouter: { connected: false, model: "saved-router" } })
    const cardTree = drive(card)()
    const keyField = descendants(cardTree).find(child => typeof child.type === "function" && child.type.name === "KeyField")!
    const pending = deferredFormStep()
    const render = drive(keyField)
    const props = { ...keyField.props, onSave: () => pending.promise, saving: false }
    let tree = render(props)
    descendants(tree).find(child => child.props.type === "password")!.props.onChange({ target: { value: "sk-or-new-draft-long-enough" } })
    tree = render(props)
    descendants(tree).find(child => typeof child.props.onClick === "function")!.props.onClick()
    await flushFormMicrotasks()
    expect(descendants(render(props)).find(child => child.props.type === "password")!.props.disabled).toBe(true)
    pending.finish(); await flushFormMicrotasks()
    expect(descendants(render(props)).find(child => child.props.type === "password")!.props.disabled).toBe(false)
  })
  it("does not erase a newer controlled key draft when an earlier save finishes", async () => {
    const card = await actualProviderChild("OpenRouterCard", { openRouter: { connected: false, model: "saved-router" } })
    const keyField = descendants(drive(card)()).find(child => typeof child.type === "function" && child.type.name === "KeyField")!
    const pending = deferredFormStep()
    let value = "sk-or-first-draft-long-enough"
    const setValue = (next: string | ((previous: string) => string)) => { value = typeof next === "function" ? next(value) : next }
    const render = drive(keyField)
    const props = () => ({ ...keyField.props, draft: { value, setValue }, onSave: () => pending.promise, saving: false })
    descendants(render(props())).find(child => typeof child.props.onClick === "function")!.props.onClick()
    value = "sk-or-newer-draft-long-enough" // The parent can retain a newer draft after switching auth methods.
    pending.finish(); await flushFormMicrotasks()
    expect(value).toBe("sk-or-newer-draft-long-enough")
  })
  it("keeps the OpenRouter model and key locked after mutation while overview invalidation is pending", async () => {
    const card = await actualProviderChild("OpenRouterCard", { openRouter: { connected: false, model: "saved-router" } })
    const render = drive(card)
    const keyField = descendants(render()).find(child => typeof child.type === "function" && child.type.name === "KeyField")!
    const invalidation = deferredFormStep()
    calls.results["providerConnect.overview"].invalidate = () => invalidation.promise
    const save = keyField.props.onSave("sk-or-synthetic-draft")
    await flushFormMicrotasks()
    const fieldset = descendants(render()).find(child => child.type === "fieldset")
    expect(fieldset?.props.disabled).toBe(true)
    expect(descendants(fieldset).some(child => child.props["aria-label"] === "Модель OpenRouter")).toBe(true)
    invalidation.finish(); await save
    expect(descendants(render()).find(child => child.type === "fieldset")!.props.disabled).toBe(false)
  })
})
