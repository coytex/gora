/**
 * Which MCP servers of Settings → MCP apply to the selected project.
 *
 * The settings discovery (`claude.getAllMcpConfig`, `codex.getAllMcpConfig`)
 * returns one group per source: «Global» (user level), `Plugin: <source>` for
 * an approved plugin, and one group per project that has its own servers
 * (`.mcp.json`, `~/.claude.json` projects, a trusted `.codex/config.toml`).
 * A run only gets the global servers plus its own project's, so the page shows
 * exactly that for the selected project and moves the other projects' servers
 * to a separate, collapsed list grouped by project.
 */
import type { Translate } from "../../../../../shared/i18n"

export type McpScopeKind = "global" | "plugin" | "project"

export type McpScopedItem = { groupName: string; projectPath: string | null }

/** Plugin groups are named `Plugin: <marketplace:name>`; a project folder named «plugin» is still a project. */
export function isPluginGroupName(groupName: string): boolean {
  return /^plugin:/i.test(groupName.trim())
}

export function mcpScopeKind(item: McpScopedItem): McpScopeKind {
  if (isPluginGroupName(item.groupName)) return "plugin"
  return item.projectPath ? "project" : "global"
}

export function pluginNameOf(groupName: string): string {
  return groupName.trim().replace(/^plugin:\s*/i, "")
}

function normalizePath(value: string): string {
  return value.replace(/[\\/]+$/, "") || value
}

export function sameProjectPath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  return normalizePath(a) === normalizePath(b)
}

/** True when a run in `projectPath` gets this server: user-level and plugin servers, and the project's own. */
export function appliesToProject(item: McpScopedItem, projectPath: string | null | undefined): boolean {
  return mcpScopeKind(item) !== "project" || sameProjectPath(item.projectPath, projectPath)
}

export type McpProjectGroup<T> = { projectPath: string; groupName: string; items: T[] }

/**
 * `visible`: what applies to the selected project (with no project selected,
 * the user-level and plugin servers). `otherProjects`: every other project's
 * own servers, one group per project, sorted by name.
 */
export function partitionMcpByProject<T extends McpScopedItem>(
  items: readonly T[],
  projectPath: string | null | undefined,
): { visible: T[]; otherProjects: Array<McpProjectGroup<T>> } {
  const visible: T[] = []
  const byProject = new Map<string, McpProjectGroup<T>>()
  for (const item of items) {
    if (appliesToProject(item, projectPath)) {
      visible.push(item)
      continue
    }
    const key = normalizePath(item.projectPath!)
    const group = byProject.get(key) ?? { projectPath: item.projectPath!, groupName: item.groupName, items: [] }
    group.items.push(item)
    byProject.set(key, group)
  }
  const otherProjects = [...byProject.values()].sort((a, b) => a.groupName.localeCompare(b.groupName))
  return { visible, otherProjects }
}

/** The name a project is shown with: its Gora name when known, else the folder name. */
export function projectDisplayName(
  item: McpScopedItem,
  projectNames: ReadonlyMap<string, string>,
): string {
  if (item.projectPath) {
    const named = projectNames.get(normalizePath(item.projectPath))
    if (named) return named
  }
  return item.groupName
}

export function projectNameMap(projects: ReadonlyArray<{ path?: string | null; name?: string | null }> | undefined): Map<string, string> {
  const map = new Map<string, string>()
  for (const project of projects ?? []) {
    if (project.path && project.name) map.set(normalizePath(project.path), project.name)
  }
  return map
}

/** «Все проекты», «Плагин: …» or «Проект: …» for a row and its detail. */
export function mcpScopeLabel(
  item: McpScopedItem,
  t: Translate,
  projectNames: ReadonlyMap<string, string>,
): string {
  switch (mcpScopeKind(item)) {
    case "plugin": return t("settingsAgents.mcp.pluginScope", { name: pluginNameOf(item.groupName) })
    case "project": return t("settingsAgents.mcp.projectNamed", { name: projectDisplayName(item, projectNames) })
    default: return t("settingsAgents.mcp.allProjects")
  }
}

/** Servers that count as working: connected and not switched off. */
export function isActiveMcpServer(server: { status: string; config?: Record<string, unknown> }): boolean {
  if (server.status !== "connected") return false
  return server.config?.disabled !== true && server.config?.enabled !== false
}
