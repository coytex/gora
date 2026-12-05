import { describe, expect, it } from "vitest"
import { translate } from "../../../../../lib/i18n"
import { appliesToProject, isActiveMcpServer, mcpScopeKind, mcpScopeLabel, partitionMcpByProject, projectNameMap } from "../mcp-scope"

const ORDERS = "/srv/gora/files/workspaces/orders"
const CONTOUR = "/srv/gora/files/workspaces/contour"
const HELPDESK = "/srv/gora/files/workspaces/Helpdesk"

// What Settings → MCP lists on the server: orders and contour have their own .mcp.json, Helpdesk has none.
const items = [
  { key: "claude:Global:user-wide", groupName: "Global", projectPath: null },
  { key: "claude:plugin", groupName: "Plugin: marketplace:memory", projectPath: null },
  { key: "claude:rt:acme-memory", groupName: "orders", projectPath: ORDERS },
  { key: "claude:rt:context7", groupName: "orders", projectPath: ORDERS },
  { key: "codex:rt:acme-memory", groupName: "orders", projectPath: ORDERS },
  { key: "claude:contour:initin-memory", groupName: "contour", projectPath: CONTOUR },
]
const names = projectNameMap([{ path: ORDERS, name: "orders" }, { path: CONTOUR, name: "Contour" }, { path: HELPDESK, name: "Helpdesk" }])

describe("MCP servers in the selected project's scope", () => {
  it("shows only the user-level and plugin servers for a project without its own (Helpdesk)", () => {
    const { visible, otherProjects } = partitionMcpByProject(items, HELPDESK)
    expect(visible.map((item) => item.key)).toEqual(["claude:Global:user-wide", "claude:plugin"])
    expect(otherProjects.map((group) => [group.groupName, group.items.length])).toEqual([["contour", 1], ["orders", 3]])
  })

  it("shows the project's own servers in that project", () => {
    const { visible, otherProjects } = partitionMcpByProject(items, `${ORDERS}/`)
    expect(visible.map((item) => item.key)).toEqual([
      "claude:Global:user-wide", "claude:plugin", "claude:rt:acme-memory", "claude:rt:context7", "codex:rt:acme-memory",
    ])
    expect(otherProjects.map((group) => group.projectPath)).toEqual([CONTOUR])
  })

  it("lists every project's servers by project when no project is selected", () => {
    const { visible, otherProjects } = partitionMcpByProject(items, null)
    expect(visible).toHaveLength(2)
    expect(otherProjects.flatMap((group) => group.items)).toHaveLength(4)
  })

  it("labels a project group as a project, not as a plugin", () => {
    const t = translate
    expect(mcpScopeLabel(items[2], t, names)).toBe(t("settingsAgents.mcp.projectNamed", { name: "orders" }))
    expect(mcpScopeLabel(items[5], t, names)).toBe(t("settingsAgents.mcp.projectNamed", { name: "Contour" }))
    expect(mcpScopeLabel(items[2], t, names)).not.toBe(t("settingsAgents.mcp.pluginScope", { name: "orders" }))
    expect(mcpScopeLabel(items[1], t, names)).toBe(t("settingsAgents.mcp.pluginScope", { name: "marketplace:memory" }))
    expect(mcpScopeLabel(items[0], t, names)).toBe(t("settingsAgents.mcp.allProjects"))
  })

  it("treats only a «Plugin:» group as a plugin: a project folder named plugin stays a project", () => {
    expect(mcpScopeKind({ groupName: "my-plugin", projectPath: "/work/my-plugin" })).toBe("project")
    expect(mcpScopeKind({ groupName: "Plugin: acme:tools", projectPath: null })).toBe("plugin")
    expect(appliesToProject({ groupName: "my-plugin", projectPath: "/work/my-plugin" }, HELPDESK)).toBe(false)
  })

  it("counts only connected, switched-on servers as active", () => {
    expect(isActiveMcpServer({ status: "connected" })).toBe(true)
    expect(isActiveMcpServer({ status: "mac-path-missing" })).toBe(false)
    expect(isActiveMcpServer({ status: "connected", config: { disabled: true } })).toBe(false)
  })
})
