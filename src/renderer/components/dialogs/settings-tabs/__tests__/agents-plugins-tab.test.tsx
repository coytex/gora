/**
 * Settings → Расширения → Плагины, server-rendered with tRPC stubbed: the tab
 * opens on the catalog (cards, category chips, «Для: Claude · Codex · Kimi»,
 * «нужен ключ», install states), and its other view is still the list of the
 * plugins the agents have.
 */
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { bundledPluginCatalog } from "../../../../../shared/plugin-catalog"

const catalog = bundledPluginCatalog()
const pick = (id: string) => catalog.entries.find((entry) => entry.id === id)!
const items = ["claude:commit-commands", "webapp-testing", "github", "memory", "canvas-design", "claude:hookify", "claude:theme-examples", "claude:terraform"].map((id) => ({ entry: pick(id) }))
const data: Record<string, unknown> = {
  "plugins.catalog": { generatedAt: catalog.generatedAt, marketplaceCommit: null, items },
  "plugins.catalogStatus": { "claude:commit-commands": { state: "installed" }, "webapp-testing": { state: "installing" }, github: { state: "error", error: { code: "network", detail: "" } }, memory: { state: "outdated" }, "canvas-design": { state: "conflict" }, "claude:terraform": { state: "installed", missingVariables: ["TFE_TOKEN"], contents: { skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 1, variables: ["TFE_TOKEN"] } } },
  "plugins.list": [{ name: "commit-commands", version: "1.0.1", description: "Git commit helpers", path: "/x", source: "claude-plugins-official:commit-commands", marketplace: "claude-plugins-official", isDisabled: false, components: { commands: [], skills: [], agents: [], mcpServers: [] } }],
  "claude.getAllMcpConfig": { groups: [] },
}

vi.mock("../../../../lib/trpc", () => {
  const node = (path: string[]): unknown => new Proxy({}, {
    get: (_target, key: string) =>
      key === "useQuery" ? () => ({ data: data[path.join(".")], isLoading: false, isFetching: false, isError: false, refetch: async () => ({}) })
      : key === "useMutation" ? () => ({ mutate: () => {}, mutateAsync: async () => ({}), isPending: false })
      : key === "useUtils" ? () => node([])
      : node([...path, key]),
  })
  return { trpc: node([]) }
})
vi.mock("../../../../lib/runtime-target", () => ({ useRuntimeTarget: () => ({ target: { kind: "local", status: "local" } }) }))
vi.mock("../../../../features/agents/atoms", async () => {
  const { atom } = await import("jotai")
  return { settingsPluginsSidebarWidthAtom: atom(240) }
})

import { TooltipProvider } from "../../../ui/tooltip"
import { AgentsPluginsTab, PluginDetail } from "../agents-plugins-tab"

const render = (props: { initialSelection?: { itemId?: string } } = {}) =>
  renderToStaticMarkup(<TooltipProvider><AgentsPluginsTab embedded {...(props as object)} /></TooltipProvider>)

describe("Settings → Плагины", () => {
  const html = render()

  it("opens on the catalog with a search field, a Каталог / Установленные switch and category chips", () => {
    expect(html).toContain("data-plugin-catalog")
    expect(html).toContain("Поиск по каталогу")
    expect(html).toContain("Каталог")
    expect(html).toContain("Установленные")
    expect(html).toContain("Сторонние")
    expect(html).toContain("Разработка")
    expect(html).toContain("Обновить каталог")
  })

  it("shows a card per plugin with what it contains and where it works, never a per-engine badge", () => {
    expect(html).toContain('data-plugin-id="claude:commit-commands"')
    expect(html).not.toContain("Для: Claude")
    expect(html).not.toContain("data-plugin-engines")
    expect(html).toContain("навыки 1")
    expect(html).toContain("MCP 1")
    expect(html).toContain("команды 4")
    expect(html).toContain("Работает во всех агентах")
  })

  it("keeps ONE line on the card for where it works, with «есть ограничения» when there are limits, and the notes off the card", () => {
    const hookify = html.slice(html.indexOf('data-plugin-id="claude:hookify"'), html.indexOf('data-plugin-id="claude:theme-examples"'))
    expect(hookify).toContain("хуки")
    expect(hookify).toContain("Работает во всех агентах · есть ограничения")
    expect(hookify).toContain('data-plugin-limits="true"')
    expect(hookify).not.toContain("У ACP-агентов")
    expect(hookify).not.toContain("transcript")
    expect(hookify).not.toContain("data-plugin-hook-note")
    expect(hookify.match(/data-plugin-universal/g)).toHaveLength(1)
    const memory = html.slice(html.indexOf('data-plugin-id="memory"'), html.indexOf('data-plugin-id="canvas-design"'))
    expect(memory).toContain("Работает во всех агентах<")
    expect(memory).toContain('data-plugin-limits="false"')
    expect(html).not.toContain("только в Claude Code")
  })

  it("puts the limits in the installed plugin's detail panel: the ACP pre-tool note, the transcript note, hooks Gora cannot run", () => {
    const plugin = { name: "hookify", version: "1", path: "/x", source: "mp:hookify", marketplace: "mp", isDisabled: false, components: { commands: [], skills: [], agents: [], mcpServers: [], hooks: 4, hooksSkipped: 1 } }
    const detail = renderToStaticMarkup(<TooltipProvider><PluginDetail plugin={plugin as never} onToggleEnabled={() => undefined} isTogglingEnabled={false} onNavigateToTab={() => undefined} mcpServerStatuses={{}} onMcpAuth={() => undefined} isAuthenticating={false} /></TooltipProvider>)
    expect(detail).toContain("У ACP-агентов хук до инструмента срабатывает только там, где агент спрашивает разрешение")
    expect(detail).toContain("Правила хуков, которые читают историю чата (transcript), работают только в Claude")
    expect(detail).toContain("Хуков, которые Гора не умеет запускать: 1")
  })

  it("keeps the name readable: badges have their own row under the title, the title row holds the name only", () => {
    const github = html.slice(html.indexOf('data-plugin-id="github"'), html.indexOf('data-plugin-id="memory"'))
    expect(github).toMatch(/<header class="plugin-card-head"><h3 class="plugin-card-name"[^>]*>GitHub<\/h3><\/header><div class="plugin-card-badges">/)
    expect(github).toContain("нужен ключ")
    const badges = github.slice(github.indexOf("plugin-card-badges"), github.indexOf("plugin-card-description"))
    expect(badges).toContain("нужен ключ")
  })

  it("puts a gap between an icon and its label on the buttons", () => {
    expect(html).toMatch(/<button[^>]*class="[^"]*\bgap-2\b[^"]*"[^>]*>(?:<svg[\s\S]*?<\/svg>)?Установить/)
    expect(html).toMatch(/<button[^>]*class="[^"]*\bgap-2\b[^"]*"[^>]*>(?:<svg[\s\S]*?<\/svg>)Обновить каталог/)
  })

  it("lists the variables a plugin will need (names only) before install, and after install says it needs setup and which are not set", () => {
    const terraform = html.slice(html.indexOf('data-plugin-id="claude:terraform"'))
    expect(terraform).toContain("data-plugin-needs-setup")
    expect(terraform).toContain("нужна настройка")
    expect(terraform).toContain("Не задано: TFE_TOKEN")
    expect(terraform).toContain("MCP 1")
    const catalog = bundledPluginCatalog().entries.find((entry) => entry.id === "claude:terraform")!
    data["plugins.catalogStatus"] = {}
    data["plugins.catalog"] = { generatedAt: "x", marketplaceCommit: null, items: [{ entry: catalog }] }
    const before = render()
    expect(before).toContain("Понадобятся значения: TFE_TOKEN")
    expect(before).not.toContain("data-plugin-needs-setup")
  })

  it("asks for each variable of an installed plugin in the detail panel: a write-only password field, set or not set, and never a value", () => {
    const plugin = { name: "terraform", version: "1", path: "/x", source: "mp:terraform", marketplace: "mp", isDisabled: false, components: { commands: [], skills: [], agents: [], mcpServers: ["terraform"], hooks: 0 }, variables: [{ name: "TFE_TOKEN", set: false }, { name: "TFE_ORG", set: true }] }
    const detail = renderToStaticMarkup(<TooltipProvider><PluginDetail plugin={plugin as never} onToggleEnabled={() => undefined} isTogglingEnabled={false} onNavigateToTab={() => undefined} mcpServerStatuses={{}} onMcpAuth={() => undefined} isAuthenticating={false} /></TooltipProvider>)
    expect(detail).toContain("Настройка")
    expect(detail).toContain('data-plugin-variable="TFE_TOKEN"')
    expect(detail).toContain('data-plugin-variable-set="false"')
    expect(detail).toContain('data-plugin-variable-set="true"')
    expect(detail).toContain("Не задано: сервер выключен")
    expect(detail).toContain("Задано")
    expect(detail.match(/type="password"/g)).toHaveLength(2)
    expect(detail).not.toMatch(/<input type="password"[^>]*value="[^"]+"/)
    expect(detail).toContain("Очистить")
  })

  it("promises nothing for hook files Gora does not run: «хуки не поддерживаются», no hook claim, no ACP or transcript note", () => {
    const theme = html.slice(html.indexOf('data-plugin-id="claude:theme-examples"'))
    expect(theme).toContain("хуки не поддерживаются")
    expect(theme).not.toContain("хуки тоже")
    expect(theme).not.toContain("data-plugin-hook-note")
    expect(theme).not.toContain("data-plugin-transcript-note")
    expect(theme).toContain("Работает во всех агентах")
  })

  it("shows the contents of a git-sourced plugin only after install, and until then says they are unknown", () => {
    const external = catalog.entries.find((entry) => entry.recipes[0]?.kind === "claude-plugin" && !entry.contents)!
    data["plugins.catalog"] = { generatedAt: catalog.generatedAt, marketplaceCommit: null, items: [{ entry: external }] }
    const status = data["plugins.catalogStatus"]
    data["plugins.catalogStatus"] = {}
    expect(render()).toContain("Состав появится после установки")
    data["plugins.catalogStatus"] = { [external.id]: { state: "installed", contents: { skills: 3, commands: 2, agents: 0, mcp: 1, hooks: 0 } } }
    expect(render()).toContain("навыки 3 · команды 2 · MCP 1")
    data["plugins.catalog"] = { generatedAt: catalog.generatedAt, marketplaceCommit: null, items }
    data["plugins.catalogStatus"] = status
  })

  it("marks services that need a key and shows each install state with its action", () => {
    expect(html).toMatch(/data-plugin-id="github"[^>]*>[\s\S]*нужен ключ/)
    expect(html).toContain('data-plugin-state="installed"')
    expect(html).toContain("Установлен")
    expect(html).toContain("Устанавливаем")
    expect(html).toContain("Повторить")
    expect(html).toContain("Нет доступа к сети")
    expect(html).toContain("Обновить")
    expect(html).toContain("Удалить")
  })

  it("keeps the installed-plugins list of the same tab as its other view", () => {
    const installed = render({ initialSelection: { itemId: "claude-plugins-official:commit-commands" } })
    expect(installed).toContain("Commit Commands")
    expect(installed).not.toContain("data-plugin-catalog")
  })
})
