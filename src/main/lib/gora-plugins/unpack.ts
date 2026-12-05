/**
 * Unpacking a plugin into Gora: its parts are given to Gora's own mechanisms,
 * which reach every engine, once, when the plugin is installed.
 *
 *  - skills: copied into the shared skills folder (`~/.agents/skills`, which
 *    Claude, Codex and Kimi read; API agents get the same folder through their
 *    Skill tool), as `<plugin>-<skill>` with a marker of their owner;
 *  - MCP servers: registered in Gora's MCP registry (mcp-registry.ts);
 *  - commands and agents are read from the install folder by Gora's command
 *    and agent lists (they follow the plugin's switch there);
 *  - hooks are run by Gora's own hook runner in front of every engine (gora-plugins/hooks); Claude Code's loader stays off.
 */
import { cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { readSkillFrontmatter, sanitizeSkillName } from "../agent-skills/install-skill"
import type { GoraMcpServer, McpRegistry } from "./mcp-registry"
import { partCounts, readPluginParts, type PartCounts, type PluginParts } from "./parts"
import type { ManagedPlugin, PluginState } from "./state"

export interface UnpackPorts {
  skillsDir(): string
  ensureSkillLayout(): Promise<unknown>
  mcp: McpRegistry
  state: PluginState
  /** Sets Claude Code's own loader for the plugin (settings.json `enabledPlugins`). */
  setNative(source: string, native: boolean): Promise<void>
  /** Removes the values the owner gave the plugin's variables (they go with the plugin). */
  clearVariables?(source: string): void
}

export interface UnpackResult {
  parts: PluginParts
  counts: PartCounts
  skills: string[]
  mcp: string[]
  /** Parts that could not be given to Gora because the name is taken by something else. */
  skipped: string[]
}

const MARKER = ".gora-source.json"

const pluginName = (source: string) => source.slice(source.indexOf(":") + 1)

/** What a plugin installed from a URL or an archive adds to the plain unpacking (gora-plugins/ext). */
export interface UnpackExtras {
  /** A skill that has the plugin's own name keeps that name (`juice`, not `juice-juice`). */
  plainSameName?: boolean
  /** Changes a skill's SKILL.md text on its way to the shared folder (the original file is untouched). */
  transformSkill?(text: string, skill: string, folder: string): string
  /** Changes a server on its way to the registry (access, auth). */
  decorateServer?(server: Omit<GoraMcpServer, "owner">): Omit<GoraMcpServer, "owner">
  origin?: ManagedPlugin["origin"]
}

function skillFolder(source: string, skill: string, extras?: UnpackExtras): string {
  if (extras?.plainSameName && skill === pluginName(source)) return sanitizeSkillName(skill)
  return sanitizeSkillName(`${pluginName(source)}-${skill}`)
}

async function ownerOf(dir: string): Promise<string | null | undefined> {
  if (!(await lstat(dir).then(() => true, () => false))) return undefined
  return readFile(join(dir, MARKER), "utf8").then((text) => (JSON.parse(text) as { plugin?: string }).plugin ?? null, () => null)
}

/** The SKILL.md text with its frontmatter \`name\` set (added when missing). */
export function withSkillName(text: string, name: string): string {
  const match = /^(---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/.exec(text)
  if (!match) return text
  const lines = match[2]!.split(/\r?\n/)
  const at = lines.findIndex((line) => /^name\s*:/.test(line))
  if (at >= 0) lines[at] = `name: ${name}`
  else lines.unshift(`name: ${name}`)
  return `${match[1]}${lines.join("\n")}${match[3]}${text.slice(match[0].length)}`
}

async function copySkills(ports: UnpackPorts, source: string, parts: PluginParts, extras?: UnpackExtras): Promise<{ done: string[]; skipped: string[] }> {
  const done: string[] = [], skipped: string[] = []
  await ports.ensureSkillLayout()
  for (const skill of parts.skills) {
    const folder = skillFolder(source, skill.name, extras)
    if (!folder) { skipped.push(skill.name); continue }
    const target = join(ports.skillsDir(), folder)
    const owner = await ownerOf(target)
    // Only a copy of this same plugin is ever replaced.
    if (owner !== undefined && owner !== source) { skipped.push(skill.name); continue }
    const temporary = `${target}.${randomUUID()}.tmp`
    await mkdir(ports.skillsDir(), { recursive: true })
    await cp(skill.dir, temporary, { recursive: true, dereference: false })
    // The folder name is the skill's name for every engine.
    const skillMd = join(temporary, "SKILL.md")
    const text = await readFile(skillMd, "utf8")
    const named = readSkillFrontmatter(text)?.name !== folder ? withSkillName(text, folder) : text
    const final = extras?.transformSkill ? extras.transformSkill(named, skill.name, folder) : named
    if (final !== text) await writeFile(skillMd, final)
    await writeFile(join(temporary, MARKER), JSON.stringify({ plugin: source, skill: skill.name, installedAt: new Date().toISOString() }, null, 2))
    await rm(target, { recursive: true, force: true })
    await rename(temporary, target)
    done.push(folder)
  }
  return { done, skipped }
}

/** Removes the copies this plugin made (all of them, or those not in `keep`). Folders without this plugin's marker are never touched. */
async function removeSkillCopies(ports: UnpackPorts, source: string, keep: ReadonlySet<string> = new Set()): Promise<string[]> {
  const removed: string[] = []
  for (const name of await readdir(ports.skillsDir()).catch(() => [])) {
    if (keep.has(name)) continue
    const dir = join(ports.skillsDir(), name)
    if ((await ownerOf(dir)) === source) { await rm(dir, { recursive: true, force: true }); removed.push(name) }
  }
  if (removed.length) await ports.ensureSkillLayout()
  return removed
}

/** Gives the plugin installed at `installPath` to Gora's mechanisms and records it as managed. */
export async function unpackPlugin(ports: UnpackPorts, source: string, installPath: string, extras?: UnpackExtras): Promise<UnpackResult> {
  const parts = await readPluginParts(installPath)
  const skills = await copySkills(ports, source, parts, extras)
  const decorated = parts.mcp.map((server) => (extras?.decorateServer ? extras.decorateServer(server) : server))
  const registered = await ports.mcp.register(decorated.map((server) => ({ ...server, owner: source })))
  // An update: what this plugin brought before and the new version dropped goes away (only what Gora installed for it).
  await removeSkillCopies(ports, source, new Set(skills.done))
  await ports.mcp.pruneOwner(source, decorated.map((server) => server.name))
  // Claude Code's own plugin loader stays off: Gora runs the plugin's hooks itself, for every engine (gora-plugins/hooks).
  await ports.setNative(source, false)
  await ports.state.set(source, { enabled: true, native: false, installPath, ...(extras?.origin ? { origin: extras.origin } : {}) })
  return { parts, counts: partCounts(parts), skills: skills.done, mcp: registered.registered, skipped: [...skills.skipped, ...registered.refused] }
}

/** Takes a plugin's parts back out. */
export async function removeUnpackedPlugin(ports: UnpackPorts, source: string): Promise<void> {
  await removeSkillCopies(ports, source)
  await ports.mcp.unregisterOwner(source)
  ports.clearVariables?.(source)
  await ports.setNative(source, false)
  await ports.state.remove(source)
}

/** The plugin's switch: skills appear in or leave the shared folder (servers follow the switch where they are read). Native follows only for hooks. */
export async function setPluginEnabled(ports: UnpackPorts, source: string, enabled: boolean, extras?: UnpackExtras): Promise<boolean> {
  const plugin = (await ports.state.list())[source]
  if (!plugin) return false
  if (enabled) await copySkills(ports, source, await readPluginParts(plugin.installPath), extras)
  else await removeSkillCopies(ports, source)
  await ports.setNative(source, false)
  await ports.state.set(source, { ...plugin, enabled })
  return true
}
