/**
 * A server's «Где работает» / «Авторизация» sections, server-rendered with
 * tRPC stubbed: the scope switch with the project checklist, and per-project
 * status rows that show masked previews only.
 */
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

const ORDERS = "/srv/gora/files/workspaces/orders"
const HELPDESK = "/srv/gora/files/workspaces/Helpdesk"
const data: Record<string, unknown> = {}

vi.mock("../../../../../lib/trpc", () => {
  const node = (path: string[]): unknown => new Proxy({}, {
    get: (_target, key: string) =>
      key === "useQuery" ? () => ({ data: data[path.join(".")], isLoading: false })
      : key === "useMutation" ? () => ({ mutate: () => {}, mutateAsync: async () => ({}), isPending: false })
      : key === "useUtils" ? () => node([])
      : node([...path, key]),
  })
  return { trpc: node([]) }
})

import { McpPolicySections, mcpAuthKind } from "../mcp-policy-sections"

const projects = [{ name: "orders", path: ORDERS }, { name: "Helpdesk", path: HELPDESK }]
const oauthServer = { name: "linear", status: "connected", tools: [], needsAuth: true, config: { url: "https://linear.invalid/mcp" } }
const render = (server = oauthServer) =>
  renderToStaticMarkup(<McpPolicySections engine="claude" origin="__global__" server={server} projects={projects} />)

describe("MCP server policy sections", () => {
  it("shows the scope switch and the checklist of projects", () => {
    data["mcpPolicy.get"] = { policy: { scope: "projects", projects: [ORDERS], auth: "shared" }, stored: true, credentials: [] }
    const html = render()
    expect(html).toContain("Где работает")
    expect(html).toContain("Во всех проектах")
    expect(html).toContain("Только в выбранных")
    expect(html).toContain("Helpdesk")
    expect(html).toContain("Общая для всех проектов")
  })

  it("per-project auth: a status row per project, «Не авторизован» where there is no login", () => {
    data["mcpPolicy.get"] = { policy: { scope: "global", projects: [], auth: "per-project" }, stored: true, credentials: [{ projectPath: ORDERS, oauth: true, keys: {} }] }
    const html = render()
    expect(html).toContain("Отдельная для каждого проекта")
    expect(html).toContain("Авторизован")
    expect(html).toContain("Не авторизован")
    expect(html).toContain("Войти")
    expect(html).toContain("Выйти")
  })

  it("a key-based server offers «Изменить ключ» and shows only the masked preview", () => {
    data["mcpPolicy.get"] = { policy: { scope: "global", projects: [], auth: "per-project" }, stored: true, credentials: [{ projectPath: ORDERS, oauth: false, keys: { API_KEY: "••••a1b2" } }] }
    const html = render({ name: "db", status: "connected", tools: [], needsAuth: false, config: { command: "node", env: { API_KEY: "••••" } } } as never)
    expect(html).toContain("Изменить ключ")
    expect(html).toContain("API_KEY ••••a1b2")
  })

  it("no «Авторизация» section for a server without credentials", () => {
    data["mcpPolicy.get"] = { policy: { scope: "global", projects: [], auth: "shared" }, stored: false, credentials: [] }
    expect(render({ name: "docs", status: "connected", tools: [], needsAuth: false, config: { url: "https://docs.invalid/mcp" } } as never)).not.toContain("Авторизация")
  })
})

describe("mcpAuthKind", () => {
  it("tells OAuth, header keys and env keys apart", () => {
    expect(mcpAuthKind("claude", oauthServer)).toEqual({ kind: "oauth" })
    expect(mcpAuthKind("codex", { needsAuth: false, config: { url: "https://x.invalid", authStatus: "o_auth" } })).toEqual({ kind: "oauth" })
    expect(mcpAuthKind("codex", { needsAuth: false, config: { url: "https://x.invalid", bearerTokenEnvVar: "TOKEN" } })).toEqual({ kind: "keys", field: "headers", names: ["Authorization"] })
    expect(mcpAuthKind("claude", { needsAuth: false, config: { command: "node", env: { API_KEY: "••••" } } })).toEqual({ kind: "keys", field: "env", names: ["API_KEY"] })
    expect(mcpAuthKind("claude", { needsAuth: false, config: { command: "node" } })).toBeNull()
  })
})
