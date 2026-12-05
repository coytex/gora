import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({ slots: [] as any[], index: 0, effects: [] as Array<() => unknown>, buttons: [] as any[], selects: [] as any[], writes: [] as any[], dirty: false, profile: "server/profile", target: {} as any, defaults: {} as any, catalog: {} as any, routing: {} as any, result: {} as any, pending: null as Promise<any> | null, enabled: [] as boolean[] }))
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react")
  return { ...actual,
    useState: (initial: any) => { const index = f.index++; if (!(index in f.slots)) f.slots[index] = typeof initial === "function" ? initial() : initial; return [f.slots[index], (next: any) => { f.slots[index] = typeof next === "function" ? next(f.slots[index]) : next }] },
    useRef: (initial: any) => { const index = f.index++; if (!(index in f.slots)) f.slots[index] = { current: initial }; return f.slots[index] },
    useEffect: (effect: () => unknown) => { f.effects.push(effect) },
  }
})
vi.mock("../../lib/runtime-target", () => ({ useRuntimeTarget: () => ({ target: f.target }), getProfileKey: () => f.profile, isProfileFenced: (target: any) => target?.kind === "local" && Boolean(target.fence) }))
vi.mock("../agents/hooks/use-provider-availability", () => ({ useProviderAvailability: () => ({ data: { customModel: null } }) }))
vi.mock("../agents/lib/legacy-subagent-selection", () => ({ captureLegacySubagentSelection: () => ({ profileKey: f.profile, codexThinking: "high" }), serializeLegacySubagentSelection: () => ({ profileKey: f.profile, provider: "cursor", model: "default[]" }) }))
vi.mock("./settings-editing", () => ({ useSettingsFormDirty: (_: string, dirty: boolean) => { f.dirty = dirty } }))
vi.mock("../../lib/trpc", () => ({ trpc: { subagents: {
  defaults: { useQuery: (_: unknown, options: any) => { f.enabled.push(options.enabled); return f.defaults } },
  catalog: { useQuery: (input: unknown, options: any) => { (f as any).catalogInput = input; f.enabled.push(options.enabled); return f.catalog } },
  routingPolicy: { useQuery: () => f.routing },
  saveDefaults: { useMutation: () => ({ mutateAsync: async (input: unknown) => { f.writes.push(input); return f.pending ?? f.result } }) },
} } }))
vi.mock("../../components/ui/button", () => ({ Button: ({ children, ...props }: any) => { f.buttons.push({ ...props, text: React.Children.toArray(children).join("") }); return <button {...props}>{children}</button> } }))
vi.mock("../../components/ui/select", () => ({ Select: ({ children, value, onValueChange }: any) => { f.selects.push({ value, change: onValueChange }); return <div>{children}</div> }, SelectContent: ({ children }: any) => <div>{children}</div>, SelectTrigger: ({ children, ...props }: any) => <button {...props}>{children}</button>, SelectItem: ({ children, disabled, title }: any) => <div data-disabled={disabled ? "true" : undefined} title={title}>{children}</div> }))
import { SubagentDefaults } from "./subagent-defaults"

function render() { f.index = 0; f.buttons = []; f.selects = []; f.effects = []; return renderToStaticMarkup(<SubagentDefaults profileKey="server/profile" />) }
function click(prefix: string) { const button = f.buttons.find(item => item.text.startsWith(prefix)); expect(button).toBeDefined(); expect(button.disabled).toBe(false); return button.onClick() }
const policy = { provider: "codex", model: "future/high", revision: 3, updatedAt: 100 }
beforeEach(() => {
  f.slots = []; f.index = 0; f.writes = []; f.dirty = false; f.pending = null; f.enabled = []; f.profile = "server/profile"
  f.target = { kind: "server", status: "connected", fence: null }
  f.defaults = { data: null, isSuccess: true, isLoading: false, error: null, refetch: vi.fn() }
  f.catalog = { data: { providers: [
    { id: "cursor", label: "Cursor", available: true, codingSubagentSupported: true, models: [{ id: "default[]", name: "Auto" }], supportsProviderDefault: true, modelSource: "runtime", stale: false },
    { id: "codex", label: "Codex", available: true, codingSubagentSupported: true, models: [{ id: "future/high", name: "Future High" }], supportsProviderDefault: true, modelSource: "runtime", stale: false },
    { id: "openai:chat", label: "API Chat", available: true, codingSubagentSupported: false, models: [], supportsProviderDefault: false, modelSource: "unsupported", stale: false, detail: "Только чат" },
  ] }, isSuccess: true, isLoading: false, error: null, refetch: vi.fn() }
  f.result = { ok: true, policy: { provider: "cursor", model: "default[]", revision: 1, updatedAt: 100 } }
  f.routing = { data: { effective: { ceiling: {} } } }
})
describe("explicit profile subagent defaults UI", () => {
  it("keeps the mounted save handler usable after StrictMode effect replay", async () => {
    render()
    const setup = f.effects[0]
    const cleanup = setup() as () => void
    cleanup(); setup()
    await click("Сохранить")
    expect(f.writes).toHaveLength(1)
    // No service text about revisions or where it is saved.
    const html = render()
    expect(html).not.toContain("ревизия")
    expect(html).not.toContain("Сервер ·")
  })
  it("opens without a write and imports the legacy choice only after an explicit action", async () => {
    const opened = render()
    expect(opened).not.toContain("пока не сохранено для профиля")
    expect(opened).toContain("Модель помощников")
    for (const effect of f.effects) effect()
    expect(f.writes).toEqual([])
    await click("Сохранить")
    expect(f.writes).toEqual([{ profileKey: "server/profile", expectedRevision: 0, provider: "cursor", model: "default[]" }])
  })
  it("saves an explicit exact choice using the loaded revision without changing local legacy preferences", async () => {
    f.defaults.data = policy
    render(); f.selects[1].change("model:future/high")
    render(); await click("Сохранить")
    expect(f.writes[0]).toEqual({ profileKey: "server/profile", expectedRevision: 3, provider: "codex", model: "future/high" })
  })
  it("round-trips an opaque catalogue ID byte for byte through an explicit save", async () => {
    const exact = "  organization/exact model/high  "
    f.defaults.data = policy
    f.catalog.data.providers[1].models = [{ id: exact, name: "Exact account model" }]
    render(); f.selects[1].change(`model:${exact}`)
    render(); await click("Сохранить")
    expect(f.writes[0].model).toBe("  organization/exact model/high  ")
  })
  it("retains the draft on conflict and uses the current revision only for explicit retry", async () => {
    f.defaults.data = policy; f.result = { ok: false, reason: "conflict", current: { ...policy, revision: 7 } }
    render(); f.selects[0].change("cursor"); render(); await click("Сохранить")
    expect(render()).toContain("Ваши изменения сохранены в форме")
    expect(f.selects[0].value).toBe("cursor")
    await click("Повторить сохранение поверх ревизии")
    expect(f.writes.map(item => item.expectedRevision)).toEqual([3, 7])
  })
  it("offers «Отменить правки» only while there is a draft, and never «Загрузить выбор профиля»", () => {
    f.defaults.data = policy
    render()
    expect(f.buttons.find(item => item.text.startsWith("Отменить"))).toBeUndefined()
    render(); f.selects[0].change("cursor"); const html = render()
    expect(f.buttons.find(item => item.text.startsWith("Отменить правки"))).toBeDefined()
    expect(html).not.toContain("Загрузить выбор профиля")
  })
  it("keeps a dirty draft mounted offline and disables profile writes", () => {
    render(); f.selects[0].change("codex"); render()
    f.target.status = "offline"
    const html = render()
    expect(html).toContain("Изменения сохранены в этой форме")
    expect(f.dirty).toBe(true)
    expect(f.enabled.slice(-2)).toEqual([false, false])
    expect(f.buttons.find(item => item.text.startsWith("Сохранить")).disabled).toBe(true)
    expect(f.writes).toEqual([])
  })
  it("retains an edited draft after a failed save instead of reverting to server data", async () => {
    f.defaults.data = policy
    render(); f.selects[0].change("cursor"); render()
    f.pending = Promise.reject(new Error("Connection lost"))
    click("Сохранить")
    await vi.waitFor(() => expect(render()).toContain("Connection lost"))
    expect(f.selects[0].value).toBe("cursor")
    expect(f.dirty).toBe(true)
  })
  it("does not query or write a fenced local profile", () => {
    f.target = { kind: "local", status: "local", fence: { serverId: "transferred" } }
    expect(render()).toContain("локальная настройка не записывается")
    expect(f.enabled).toEqual([false, false])
    expect(f.writes).toEqual([])
  })
  it("shows unsupported older runtime without a local substitute or automatic import", () => {
    f.defaults = { ...f.defaults, data: undefined, isSuccess: false, error: { message: "Missing procedure", data: { code: "NOT_FOUND" } } }
    expect(render()).toContain("Сервер нужно обновить")
    expect(f.buttons.find(item => item.text.startsWith("Сохранить")).disabled).toBe(true)
    expect(f.writes).toEqual([])
  })
  it("does not permit a chat-only API connection as a coding default", () => {
    render(); f.selects[0].change("openai:chat")
    expect(render()).toContain("только чат")
    expect(f.buttons.find(item => item.text.startsWith("Сохранить")).disabled).toBe(true)
    expect(f.writes).toEqual([])
  })
  it("keeps an existing profile model opaque instead of applying this Mac's legacy effort", () => {
    f.defaults.data = { ...policy, model: "future" }
    render()
    expect(f.selects[1].value).toBe("model:future")
    expect(f.writes).toEqual([])
  })
  it("retains a late-save response outside the new profile UI", async () => {
    let resolve!: (value: unknown) => void
    f.pending = new Promise(ready => { resolve = ready })
    render(); const saving = click("Сохранить")
    f.profile = "other/profile"
    resolve({ ok: true, policy })
    await saving
    expect(render()).not.toContain("ревизия 3")
  })
  it("greys out an engine and a model the routing rules forbid, with the reason on hover, and shows the ceiling", () => {
    f.defaults.data = policy
    f.catalog.data.providers[0] = { ...f.catalog.data.providers[0], state: "forbidden", status: "forbidden by owner policy: Cursor is on the owner's forbidden list" }
    f.catalog.data.providers[1].models = [
      { id: "future/high", name: "Future High" },
      { id: "future/ultra", name: "Future Ultra", policy: "forbidden: Future Ultra is a \"top\" tier model and the owner's ceiling is \"standard\"" },
    ]
    f.routing = { data: { effective: { ceiling: { maxTier: "standard", maxEffort: "high" } } } }
    const html = render()
    expect((f as any).catalogInput).toEqual({ policy: true })
    expect(html).toContain('data-disabled="true" title="Запрещено вашими правилами выбора: Cursor is on the owner&#x27;s forbidden list"')
    expect(html).toContain("Cursor · запрещено вашими правилами")
    expect(html).toContain("Future Ultra · запрещено вашими правилами")
    expect(html).toContain("Выше вашего потолка по моделям")
    // The allowed ones stay plain, the ceiling is said once in words.
    expect(html).toContain(">Future High<")
    expect(html).toContain("Потолок правил: модели до уровня «standard» · глубина до «high»")
  })
})
