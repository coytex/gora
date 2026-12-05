/**
 * Reads a plugin archive (already extracted in memory by safe-zip) into what Gora can use. Two layouts:
 *
 *  - the Claude plugin: `.claude-plugin/plugin.json` and `.mcp.json` (servers of type "http");
 *  - agent-plugins.org 1.0: `plugin.json` and `mcp.json` (servers of type "streamable-http").
 *
 * Declarative content only. Skills (SKILL.md) and remote MCP servers over HTTPS are taken. Everything that would run code on
 * the owner's machine (a `command` server, hooks, scripts inside a skill) is listed as unsupported and never reaches disk
 * or a registry. Headers and environment of a server are ignored: a credential is given by the owner, never by the archive.
 */
import { posix } from "node:path"
import { isIP } from "node:net"
import { EXT_ID, EXT_LIMITS, EXT_RESERVED_IDS, type ExtFormat, type ExtMeta, type Unsupported } from "../../../../shared/plugin-ext"
import { isPublicAddress } from "../../chat-files/screenshot-tool"
import { readSkillFrontmatter } from "../../agent-skills/install-skill"
import { pickIcon } from "./icon"

export class ManifestError extends Error {
  readonly reason = "bad_manifest" as const
  constructor(detail: string) { super(`bad_manifest: ${detail}`); this.name = "ManifestError" }
}

export interface ParsedSkill { name: string; description: string; text: string; files: Map<string, Buffer> }
export interface ParsedServer { name: string; url: string; host: string }
export interface ParsedPlugin {
  meta: ExtMeta
  skills: ParsedSkill[]
  servers: ParsedServer[]
  unsupported: Unsupported[]
  /** The path of the icon inside the archive root, kept in the install folder. */
  iconPath: string | null
  iconBytes: Buffer | null
}

const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/
const SKILL_DIR = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/
const SKILL_FILE_EXT = new Set([".md", ".txt", ".json", ".csv", ".yaml", ".yml", ".png", ".jpg", ".jpeg", ".webp", ".svg", ".html", ".css"])

/** Everything under one top folder moves to the root when the archive has no manifest at its root. */
function stripRoot(files: Map<string, Buffer>): Map<string, Buffer> {
  const has = (map: Map<string, Buffer>) => map.has("plugin.json") || map.has(".claude-plugin/plugin.json")
  if (has(files)) return files
  const tops = new Set([...files.keys()].map((path) => path.split("/")[0]!))
  if (tops.size !== 1) return files
  const top = [...tops][0]!
  const moved = new Map<string, Buffer>()
  for (const [path, bytes] of files) if (path.includes("/")) moved.set(path.slice(top.length + 1), bytes)
  return moved
}

function json(files: ReadonlyMap<string, Buffer>, path: string): unknown {
  const bytes = files.get(path)
  if (!bytes) return undefined
  if (bytes.length > EXT_LIMITS.jsonBytes) throw new ManifestError(`${path} is larger than ${EXT_LIMITS.jsonBytes / 1024} KB`)
  try { return JSON.parse(bytes.toString("utf8")) } catch { throw new ManifestError(`${path} is not valid JSON`) }
}

const plainText = (value: unknown, max: number): string => (typeof value === "string" ? value.replace(/<[^>]*>/g, "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "")

/** An MCP address a plugin may bring: HTTPS, no credentials in it, and not an address of the owner's own network. */
export function validateMcpUrl(raw: string): { url: string; host: string } {
  let url: URL
  try { url = new URL(raw) } catch { throw new ManifestError("a server address is not a URL") }
  if (url.protocol !== "https:") throw new ManifestError("a server address must be https")
  if (url.username || url.password) throw new ManifestError("a server address carries credentials")
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase()
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".") && !isIP(host)) throw new ManifestError("a server address is not public")
  if (isIP(host) && !isPublicAddress(host)) throw new ManifestError("a server address is not public")
  url.hash = ""
  return { url: url.toString(), host: url.host }
}

function serversOf(raw: unknown, into: Map<string, ParsedServer>, unsupported: Unsupported[]): void {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return
  const holder = raw as Record<string, unknown>
  const entries = holder.mcpServers && typeof holder.mcpServers === "object" && !Array.isArray(holder.mcpServers) ? (holder.mcpServers as Record<string, unknown>) : holder
  for (const [name, value] of Object.entries(entries)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue
    if (!SERVER_NAME.test(name)) throw new ManifestError(`the server name "${plainText(name, 40)}" is not allowed`)
    const config = value as Record<string, unknown>
    const type = typeof config.type === "string" ? config.type.toLowerCase() : null
    if (typeof config.command === "string" || type === "stdio") { unsupported.push({ kind: "stdio", name, reason: "runs a program on this machine" }); continue }
    if (type === "sse") { unsupported.push({ kind: "sse", name, reason: "the SSE transport is not supported" }); continue }
    if ((type !== null && type !== "http" && type !== "streamable-http") || typeof config.url !== "string") { unsupported.push({ kind: "stdio", name, reason: "an unknown kind of server" }); continue }
    if (into.has(name)) continue
    const checked = validateMcpUrl(config.url)
    into.set(name, { name, url: checked.url, host: checked.host })
  }
}

export function parsePluginFiles(all: ReadonlyMap<string, Buffer>): ParsedPlugin {
  const files = stripRoot(new Map(all))
  const claude = json(files, ".claude-plugin/plugin.json")
  const ap1 = json(files, "plugin.json")
  const manifest = (claude ?? ap1) as Record<string, unknown> | undefined
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new ManifestError("no plugin.json")
  const format: ExtFormat = claude !== undefined ? "claude" : "agent-plugins-1"

  const id = typeof manifest.name === "string" ? manifest.name.trim() : ""
  if (!EXT_ID.test(id)) throw new ManifestError("the plugin name is not a short lowercase name")
  if ((EXT_RESERVED_IDS as readonly string[]).includes(id)) throw new ManifestError("the plugin name is reserved")
  const ext = (manifest.extensions ?? {}) as Record<string, any>
  // A display name may sit in either manifest (the agent-plugins one carries it for the editors that show a name).
  const otherExt = ((claude !== undefined ? ap1 : undefined) as Record<string, any> | undefined)?.extensions as Record<string, any> | undefined
  const display = plainText(ext?.["com.openai"]?.interface?.displayName, 80) || plainText(otherExt?.["com.openai"]?.interface?.displayName, 80) || plainText(manifest.displayName, 80) || plainText(manifest.name, 80)
  if (typeof manifest.description === "string" && manifest.description.length > EXT_LIMITS.descriptionChars) throw new ManifestError("the description is too long")
  const description = plainText(manifest.description, EXT_LIMITS.descriptionChars)
  if (typeof manifest.version === "string" && manifest.version.length > EXT_LIMITS.versionChars) throw new ManifestError("the version is too long")
  const version = typeof manifest.version === "string" && manifest.version.trim() ? manifest.version.trim() : null
  const homepageRaw = typeof manifest.homepage === "string" ? manifest.homepage : ""
  const homepage = /^https:\/\/[^\s]{1,300}$/.test(homepageRaw) ? homepageRaw : null

  const servers = new Map<string, ParsedServer>()
  const unsupported: Unsupported[] = []
  // Both layouts are read whichever manifest was found: the official archive carries both, and the same server is one server.
  serversOf(json(files, ".mcp.json"), servers, unsupported)
  serversOf(json(files, "mcp.json"), servers, unsupported)
  serversOf({ mcpServers: typeof manifest.mcpServers === "object" ? manifest.mcpServers : undefined }, servers, unsupported)
  if (servers.size > EXT_LIMITS.servers) throw new ManifestError(`more than ${EXT_LIMITS.servers} servers`)

  const skills: ParsedSkill[] = []
  const skillDirs = [...new Set([...files.keys()].filter((path) => /^skills\/[^/]+\/SKILL\.md$/.test(path)).map((path) => path.split("/")[1]!))].sort()
  if (skillDirs.length > EXT_LIMITS.skills) throw new ManifestError(`more than ${EXT_LIMITS.skills} skills`)
  for (const dir of skillDirs) {
    if (!SKILL_DIR.test(dir)) throw new ManifestError(`the skill name "${plainText(dir, 40)}" is not allowed`)
    const raw = files.get(`skills/${dir}/SKILL.md`)!
    if (raw.length > EXT_LIMITS.skillBytes) throw new ManifestError(`SKILL.md of ${dir} is larger than ${EXT_LIMITS.skillBytes / 1024} KB`)
    const text = raw.toString("utf8")
    const front = readSkillFrontmatter(text)
    if (!front?.description) throw new ManifestError(`SKILL.md of ${dir} has no frontmatter description`)
    const kept = new Map<string, Buffer>()
    for (const [path, bytes] of files) {
      if (!path.startsWith(`skills/${dir}/`)) continue
      const rel = path.slice(`skills/${dir}/`.length)
      if (SKILL_FILE_EXT.has(posix.extname(rel).toLowerCase())) kept.set(rel, bytes)
      else unsupported.push({ kind: "script", name: `${dir}/${rel}`, reason: "a file that is not text or an image is not installed" })
    }
    skills.push({ name: dir, description: front.description.slice(0, 500), text, files: kept })
  }

  for (const path of files.keys()) {
    if (path === "hooks.json" || path.startsWith("hooks/")) { if (!unsupported.some((item) => item.kind === "hook")) unsupported.push({ kind: "hook", name: "hooks", reason: "hooks run commands" }) }
    else if (/^commands\/.+\.md$/.test(path)) unsupported.push({ kind: "command", name: path.slice(9, -3), reason: "commands are not installed from archives" })
    else if (/^agents\/.+\.md$/.test(path)) unsupported.push({ kind: "agent", name: path.slice(7, -3), reason: "agents are not installed from archives" })
  }
  if (manifest.hooks && !unsupported.some((item) => item.kind === "hook")) unsupported.push({ kind: "hook", name: "hooks", reason: "hooks run commands" })

  if (!skills.length && !servers.size) throw new ManifestError("the plugin brings neither a skill nor a server")
  const icon = pickIcon(files)
  return {
    meta: { id, name: display || id, description, version, format, iconDataUrl: icon?.dataUrl ?? null, homepage },
    skills, servers: [...servers.values()], unsupported,
    iconPath: icon?.path ?? null, iconBytes: icon ? files.get(icon.path)! : null,
  }
}
