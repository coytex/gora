/**
 * Settings → MCP in a project's scope, server-rendered with tRPC stubbed: the
 * list shows the user-level servers plus the selected project's own, other
 * projects' servers stay in a collapsed «Другие проекты» list grouped by
 * project, and a project group is never labelled as a plugin.
 */
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../../ui/tooltip"

const ORDERS = "/srv/gora/files/workspaces/orders"
const CONTOUR = "/srv/gora/files/workspaces/contour"
const HELPDESK = "/srv/gora/files/workspaces/Helpdesk"

const server = (name: string, status = "connected") => ({ name, status, tools: [{ name: "t" }], needsAuth: false, config: { url: `https://${name}.invalid` } })
const data: Record<string, unknown> = {
  "claude.getAllMcpConfig": { groups: [
    { groupName: "Global", projectPath: null, mcpServers: [server("user-wide")] },
    { groupName: "orders", projectPath: ORDERS, mcpServers: [server("acme-memory"), server("context7")] },
    { groupName: "contour", projectPath: CONTOUR, mcpServers: [server("initin-memory", "mac-path-missing")] },
  ] },
  "codex.getAllMcpConfig": { groups: [
    { groupName: "Global", projectPath: null, mcpServers: [] },
    { groupName: "orders", projectPath: ORDERS, mcpServers: [server("acme-memory", "runtime-check-required")] },
  ] },
  "acpEngine.builtinMcpServers": [],
  "projects.list": [{ id: "p-rt", name: "orders", path: ORDERS }, { id: "p-contour", name: "Contour", path: CONTOUR }, { id: "p-law", name: "Helpdesk", path: HELPDESK }],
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
  return { selectedProjectAtom: atom<null | { id: string; name: string; path: string }>(null), lastSelectedAgentIdAtom: atom(null), settingsMcpSidebarWidthAtom: atom(240) }
})

import { Provider, createStore } from "jotai"
import { selectedProjectAtom } from "../../../../features/agents/atoms"
import { AgentsMcpTab } from "../agents-mcp-tab"

const state = { project: null as null | { id: string; name: string; path: string } }
const render = () => {
  const store = createStore()
  store.set(selectedProjectAtom as never, state.project as never)
  return renderToStaticMarkup(<Provider store={store}><TooltipProvider><AgentsMcpTab embedded /></TooltipProvider></Provider>)
}

beforeEach(() => { state.project = null; data["acpEngine.builtinMcpServers"] = [] })

describe("Settings → MCP project scope", () => {
  it("in Helpdesk shows only the user-level servers; other projects' are collapsed and not counted as its own", () => {
    state.project = { id: "p-law", name: "Helpdesk", path: HELPDESK }
    const html = render()
    expect(html).toContain("user-wide")
    expect(html).not.toContain("acme-memory")
    expect(html).not.toContain("initin-memory")
    expect(html).toContain("Другие проекты · 4 сервера")
    expect(html).not.toContain("Плагин: orders")
  })

  it("explains the servers Gora adds to every Claude turn", () => {
    state.project = { id: "p-law", name: "Helpdesk", path: HELPDESK }
    const html = render()
    expect(html).toContain("Gora · Claude Code")
    expect(html).toContain("gora-subagents")
    expect(html).toContain("gora-project")
  })

  it("in the orders project shows its own servers labelled as the project, not as a plugin", () => {
    state.project = { id: "p-rt", name: "orders", path: ORDERS }
    const html = render()
    expect(html).toContain("acme-memory")
    expect(html).toContain("context7")
    expect(html).toContain("Проект: orders")
    expect(html).not.toContain("Плагин:")
    expect(html).not.toContain("initin-memory")
  })

  it("without a project lists every project's servers grouped by project, with the Mac path status", () => {
    const html = render()
    expect(html).toContain("Серверы проектов · 4")
    expect(html).toContain("Проект: orders")
    expect(html).toContain("Проект: Contour")
    expect(html).toContain("Путь с Mac — на сервере не найден")
  })

  it("lists Blender among the built-ins as a server Gora's policy can scope (the others stay read-only)", () => {
    data["acpEngine.builtinMcpServers"] = [{ name: "interix", command: "node" }, { name: "blender", command: "node" }]
    const html = render()
    expect(html).toContain("blender")
    expect(html).toContain("3D-сцены и рендер")
    expect(html).toContain("Браузер и интерфейс")
  })
})
