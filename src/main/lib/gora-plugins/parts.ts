/**
 * What a plugin is made of, read once from its install folder: skills,
 * commands, agents, MCP servers and hooks. The same reader serves the catalog
 * card (the contents line), the unpacking into Gora's own mechanisms and the
 * tests; no engine's plugin system is involved.
 */
import { readdir, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { readSkillFrontmatter } from "../agent-skills/install-skill"
import { readPluginHooksDetailed } from "./hooks/config"
import type { GoraMcpServer } from "./mcp-registry"

export interface PluginSkill { name: string; dir: string; description?: string }
export interface PluginMarkdown { name: string; file: string; description?: string }

export interface PluginParts {
  skills: PluginSkill[]
  commands: PluginMarkdown[]
  agents: PluginMarkdown[]
  /** MCP servers the plugin declares, without an owner yet. */
  mcp: Array<Omit<GoraMcpServer, "owner">>
  /** MCP servers Gora cannot register (a variable in the command itself, a malformed variable name). */
  mcpSkipped: number
  /** The variables the plugin's MCP servers need the owner to set (names only), sorted. */
  variables: string[]
  /** Hook commands Gora will actually run (command hooks of events it fires, not background ones, supported matchers). */
  hooks: number
  /** Hooks of the plugin that Gora cannot run because their matcher is outside the regex subset it runs safely. */
  hooksSkipped: number
  /** The plugin ships hook files, but none of them is something Gora runs (prompt/agent/background hooks, other events, unsupported matchers). */
  hooksUnsupported: boolean
}

export interface PartCounts {
  skills: number; commands: number; agents: number; mcp: number; hooks: number
  hooksUnsupported?: boolean; hooksSkipped?: number; mcpSkipped?: number; variables?: string[]
}

export const partCounts = (parts: PluginParts): PartCounts => ({
  skills: parts.skills.length, commands: parts.commands.length, agents: parts.agents.length, mcp: parts.mcp.length, hooks: parts.hooks,
  ...(parts.hooksUnsupported ? { hooksUnsupported: true } : {}),
  ...(parts.hooksSkipped ? { hooksSkipped: parts.hooksSkipped } : {}),
  ...(parts.mcpSkipped ? { mcpSkipped: parts.mcpSkipped } : {}),
  ...(parts.variables.length ? { variables: parts.variables } : {}),
})

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false)
}

async function readJson(path: string): Promise<unknown> {
  try { return JSON.parse(await readFile(path, "utf8")) } catch { return undefined }
}

async function markdownIn(dir: string, prefix = ""): Promise<PluginMarkdown[]> {
  const found: PluginMarkdown[] = []
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!SAFE_SEGMENT.test(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...(await markdownIn(full, `${prefix}${entry.name}:`)))
    else if (entry.isFile() && entry.name.endsWith(".md")) {
      const frontmatter = readSkillFrontmatter(await readFile(full, "utf8").catch(() => ""))
      found.push({ name: `${prefix}${entry.name.slice(0, -3)}`, file: full, ...(frontmatter?.description ? { description: frontmatter.description } : {}) })
    }
  }
  return found
}

/**
 * Variables of a plugin's MCP config. The plugin's own folder (`${CLAUDE_PLUGIN_ROOT}`) Gora expands itself. Every other
 * `${VAR}` is a setting the owner gives to this plugin (stored in the secrets vault, never in a file): the server starts
 * only when all of them are set, and only those values reach it. A variable may stand in arguments, environment, URL and
 * headers; not in the command (what runs must not depend on a stored value), and its name must be an upper-case name.
 */
export const VARIABLE_NAME = /^[A-Z][A-Z0-9_]{0,63}$/

function expand(value: string, root: string): string {
  return value.replaceAll("${CLAUDE_PLUGIN_ROOT}", root).replaceAll("${PLUGIN_ROOT}", root)
}

/** The variables a value names: required ones (no default) and all names; `ok` is false for a malformed name. */
function variablesIn(value: string): { required: string[]; ok: boolean } {
  const required: string[] = []
  let ok = true
  for (const match of value.matchAll(/\$\{([^}]*)\}/g)) {
    const [name = "", ...rest] = match[1]!.split(":-")
    if (!VARIABLE_NAME.test(name)) { ok = false; continue }
    if (rest.length === 0) required.push(name)
  }
  return { required, ok }
}

function mcpFrom(raw: unknown, root: string): { servers: PluginParts["mcp"]; skipped: number } {
  const holder = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  const entries = holder.mcpServers && typeof holder.mcpServers === "object" && !Array.isArray(holder.mcpServers) ? (holder.mcpServers as Record<string, unknown>) : holder
  const servers: PluginParts["mcp"] = []
  let skipped = 0
  for (const [name, value] of Object.entries(entries)) {
    if (!SAFE_SEGMENT.test(name) || !value || typeof value !== "object" || Array.isArray(value)) continue
    const config = value as Record<string, unknown>
    const strings = (input: unknown) => (Array.isArray(input) ? input.filter((item): item is string => typeof item === "string").map((item) => expand(item, root)) : undefined)
    const record = (input: unknown) => (input && typeof input === "object" ? Object.fromEntries(Object.entries(input as Record<string, unknown>).filter(([, item]) => typeof item === "string").map(([key, item]) => [key, expand(item as string, root)])) : undefined)
    const server: Omit<GoraMcpServer, "owner"> | null = typeof config.command === "string"
      ? { name, transport: "stdio", command: expand(config.command, root), args: strings(config.args) ?? [], ...(record(config.env) ? { env: record(config.env) } : {}) }
      : typeof config.url === "string" && /^https:\/\//.test(config.url)
        ? { name, transport: "http", url: expand(config.url, root), ...(record(config.headers) ? { headers: record(config.headers) } : {}) }
        : null
    if (!server) continue
    const found = [server.url ?? "", ...(server.args ?? []), ...Object.values(server.env ?? {}), ...Object.values(server.headers ?? {})].map(variablesIn)
    if (variablesIn(server.command ?? "").required.length > 0 || /\$\{/.test(server.command ?? "") || found.some((item) => !item.ok)) { skipped++; continue }
    const variables = [...new Set(found.flatMap((item) => item.required))].sort()
    servers.push(variables.length ? { ...server, variables } : server)
  }
  return { servers, skipped }
}

/** Reads the parts of the plugin installed in `root`. Missing folders are simply empty. */
export async function readPluginParts(root: string): Promise<PluginParts> {
  const skills: PluginSkill[] = []
  for (const entry of await readdir(join(root, "skills"), { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !SAFE_SEGMENT.test(entry.name)) continue
    const dir = join(root, "skills", entry.name)
    const text = await readFile(join(dir, "SKILL.md"), "utf8").catch(() => null)
    if (text === null) continue
    const frontmatter = readSkillFrontmatter(text)
    skills.push({ name: entry.name, dir, ...(frontmatter?.description ? { description: frontmatter.description } : {}) })
  }
  const manifest = await readJson(join(root, ".claude-plugin", "plugin.json"))
  const manifestMcp = manifest && typeof manifest === "object" ? mcpFrom({ mcpServers: (manifest as Record<string, unknown>).mcpServers }, root) : { servers: [], skipped: 0 }
  const fileMcp = mcpFrom(await readJson(join(root, ".mcp.json")), root)
  const mcp = [...fileMcp.servers, ...manifestMcp.servers.filter((server) => !fileMcp.servers.some((item) => item.name === server.name))]
  // What the card promises is what Gora runs: the same reader the runner uses decides.
  const hooked = await readPluginHooksDetailed(root, "plugin")
  const hooks = hooked.defs.length
  return {
    skills, commands: await markdownIn(join(root, "commands")), agents: await markdownIn(join(root, "agents")), mcp,
    mcpSkipped: fileMcp.skipped + manifestMcp.skipped, variables: [...new Set(mcp.flatMap((server) => server.variables ?? []))].sort(),
    hooks, hooksSkipped: hooked.skipped, hooksUnsupported: hooked.present && hooks === 0,
  }
}
