/**
 * Install, update and remove of plugins from a URL or an archive. Two phases: `inspect` downloads (or reads the upload), unpacks
 * in memory, validates and shows the owner what is inside - nothing is written; `install` takes the staged result by its token
 * (random, 15 minutes, used once) and stores it. An update is the same two phases, with the difference shown; it is never
 * automatic. The tree is immutable: `<data>/plugins-ext/<id>/<sha12>/`, written aside and renamed into place.
 *
 * Declarative only: skills go to the shared skills folder (for every engine), servers to the registry as `hub` servers; nothing
 * from an archive is executed, and what could run code is listed as unsupported and not stored.
 */
import { createHash, randomBytes } from "node:crypto"
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import {
  EXT_LIMITS, RECOMMENDED_EXT_PLUGINS, extOwner,
  type ExtCapabilities, type ExtMeta, type ExtOrigin, type ExtServer, type ExtSource, type RecommendedExt, type Unsupported,
} from "../../../../shared/plugin-ext"
import { getHubVault, type HubVault } from "../hub/vault"
import type { NetOptions } from "../hub/net"
import { getPluginHub } from "../hub/hub"
import { forgetServer } from "../hub/oauth-provider"
import { removeUnpackedPlugin, setPluginEnabled, unpackPlugin, type UnpackExtras, type UnpackPorts } from "../unpack"
import { fetchPluginZip } from "./fetch-zip"
import { ExtError } from "./errors"
import { ManifestError, parsePluginFiles, type ParsedPlugin } from "./manifest"
import { readZipSafe, ZipError } from "./safe-zip"
import { extRoot, getInstalledExt, readExtInfo, type ExtInfo } from "./store"

export interface InspectResult {
  stageToken: string
  meta: ExtMeta
  sha256: string
  skills: Array<{ name: string; description: string; bytes: number; preview: string; files: string[] }>
  servers: ExtServer[]
  unsupported: Unsupported[]
  capabilities: string[]
  existing: { version: string | null; sha256: string } | null
  /** When the id is installed already: servers that are new or moved to another address (their credentials are dropped on install). */
  serversDiff: { added: string[]; removed: string[] } | null
}

export interface UpdateCheck {
  changed: boolean
  newVersion: string | null
  stageToken: string | null
  skillsDiff: { added: string[]; removed: string[]; changed: string[] }
  serversDiff: { added: string[]; removed: string[] }
}

export interface InstallerDeps {
  ports(): UnpackPorts
  root?: string
  net?: NetOptions
  vault?: HubVault
  /** The bytes of an uploaded archive (the asset store); it is removed after it was read. */
  readUpload?(uploadId: string): Promise<Buffer>
  now?: () => number
  /** The recommended list (tests point it at a local server). */
  recommended?: readonly RecommendedExt[]
  /** Called when a plugin is removed (jobs of its generations stop). */
  onRemove?(pluginId: string): void | Promise<void>
  closeConnections?(pluginId: string): Promise<void>
}

interface Staged {
  parsed: ParsedPlugin
  sha256: string
  origin: { kind: ExtOrigin["kind"]; url: string | null }
  createdAt: number
}

/** The section added to a skill's copy: how its tools are named in Gora (the original SKILL.md is untouched). */
export function toolNamesSection(pluginId: string): string {
  // i18n-ignore: text for the model
  return `\n\n<!-- gora:tool-names -->\n## Gora tool names\n\nThe tools of this plugin are named \`plugin_${pluginId}__<tool>\` in Gora (Codex, Kimi and local engines; for example \`create_generation\` is \`plugin_${pluginId}__create_generation\`). In Claude they appear as \`mcp__gora-plugin-${pluginId}__<tool>\`. Use a tool only if it is in your tool list. If none is listed, the owner has not signed the plugin in yet: tell the owner so, and do not replace the plugin with your own work. A tool's own timeout or "still running" answer means: call it again.\n`
}

const sha12 = (sha: string) => sha.slice(0, 12)

const plainJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/** What the plugin installs for the registry and the skills folder. */
export function extExtras(id: string, origin?: UnpackExtras["origin"]): UnpackExtras {
  return {
    plainSameName: true,
    transformSkill: (text) => { const clean = restrictSkillFrontmatter(text); return clean.includes("<!-- gora:tool-names -->") ? clean : `${clean.replace(/\s+$/, "")}${toolNamesSection(id)}` },
    decorateServer: (server) => ({ ...server, name: `ext-${id}-${server.name}`, hubName: server.name, access: "hub", auth: { kind: "oauth" } }),
    ...(origin ? { origin } : {}),
  }
}

const serverKey = (server: { name: string; url: string }) => `${server.name} ${server.url}`
function serverDiff(oldServers: Array<{ name: string; url: string }>, newServers: Array<{ name: string; url: string }>) {
  const before = oldServers.map(serverKey)
  const after = newServers.map(serverKey)
  return { added: after.filter((item) => !before.includes(item)), removed: before.filter((item) => !after.includes(item)) }
}

const SKILL_FRONT_ALLOWED = new Set(["name", "description", "license"])

/** A plugin's skill keeps only name, description and license in its frontmatter: no allowed-tools, hooks, model or context. */
export function restrictSkillFrontmatter(text: string): string {
  const m = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/.exec(text)
  if (!m) return text
  let keep = false
  const lines: string[] = []
  for (const line of m[2]!.split(/\r?\n/)) {
    const key = /^([A-Za-z0-9_-]+)\s*:/.exec(line)
    if (key) keep = SKILL_FRONT_ALLOWED.has(key[1]!.toLowerCase())
    else if (line.trim() !== "" && !/^\s/.test(line)) keep = false
    if (keep) lines.push(line)
  }
  return `${m[1]}${lines.join("\n")}${m[3]}${text.slice(m[0].length)}`
}

export function createExtInstaller(deps: InstallerDeps) {
  const now = deps.now ?? Date.now
  const stages = new Map<string, Staged>()
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(task: () => Promise<T>): Promise<T> => { const run = queue.then(task, task); queue = run.catch(() => undefined); return run }
  const rootDir = () => deps.root ?? extRoot()
  const recommended = () => deps.recommended ?? RECOMMENDED_EXT_PLUGINS

  const sweep = () => { for (const [token, stage] of stages) if (now() - stage.createdAt > EXT_LIMITS.stageTtlMs) stages.delete(token) }

  async function parse(bytes: Buffer): Promise<ParsedPlugin> {
    try { return parsePluginFiles(await readZipSafe(bytes)) } catch (error) {
      if (error instanceof ZipError || error instanceof ManifestError || error instanceof ExtError) throw error
      throw new ZipError("not_zip", error instanceof Error ? error.message : "")
    }
  }

  const overlayFor = (origin: { url: string | null }): { capabilities: ExtCapabilities; paidTools: string[]; ownerOnlyTools: string[] } => {
    const item = origin.url ? recommended().find((entry) => entry.url === origin.url) : undefined
    return { capabilities: item?.capabilities ?? {}, paidTools: item?.paidTools ?? [], ownerOnlyTools: item?.ownerOnlyTools ?? [] }
  }

  async function acquire(source: ExtSource): Promise<{ bytes: Buffer; sha256: string; origin: Staged["origin"] }> {
    if (source.kind === "upload") {
      if (!deps.readUpload) throw new ExtError("not_zip", "uploads are not available")
      const bytes = await deps.readUpload(source.uploadId)
      if (bytes.length > EXT_LIMITS.archiveBytes) throw new ZipError("too_large", "archive")
      if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new ZipError("not_zip", "no PK header")
      return { bytes, sha256: createHash("sha256").update(bytes).digest("hex"), origin: { kind: "zip", url: null } }
    }
    const url = source.kind === "recommended" ? recommended().find((item) => item.id === source.id)?.url : source.url
    if (!url) throw new ExtError("bad_manifest", "unknown recommended plugin")
    const got = await fetchPluginZip(url, deps.net)
    return { bytes: got.bytes, sha256: got.sha256, origin: { kind: source.kind === "recommended" ? "recommended" : "url", url } }
  }

  function stage(parsed: ParsedPlugin, sha256: string, origin: Staged["origin"]): string {
    sweep()
    while (stages.size >= 8) stages.delete(stages.keys().next().value as string)
    const token = randomBytes(24).toString("base64url")
    stages.set(token, { parsed, sha256, origin, createdAt: now() })
    return token
  }

  async function inspect(source: ExtSource): Promise<InspectResult> {
    const { bytes, sha256, origin } = await acquire(source)
    const parsed = await parse(bytes)
    const existing = await getInstalledExt(parsed.meta.id)
    const overlay = overlayFor(origin)
    return {
      stageToken: stage(parsed, sha256, origin),
      meta: parsed.meta,
      sha256,
      skills: parsed.skills.map((skill) => ({ name: skill.name, description: skill.description, bytes: Buffer.byteLength(skill.text), preview: skill.text, files: [...skill.files.keys()].filter((rel) => rel !== "SKILL.md") })),
      servers: parsed.servers.map((server) => ({ name: server.name, host: server.host, authModes: ["oauth", "bearer"] })),
      unsupported: parsed.unsupported,
      capabilities: Object.keys(overlay.capabilities),
      existing: existing ? { version: existing.info.meta.version, sha256: existing.info.sha256 } : null,
      serversDiff: existing ? serverDiff(existing.info.servers, parsed.servers) : null,
    }
  }

  async function writeTree(id: string, staged: Staged): Promise<string> {
    const { parsed, sha256 } = staged
    const final = join(rootDir(), id, sha12(sha256))
    const exists = await readExtInfo(final)
    const overlay = overlayFor(staged.origin)
    if (exists && exists.sha256 === sha256) {
      // The same archive again: the tree is the same; only the overlay (it belongs to the address) may have changed.
      await writeFile(join(final, "ext.json"), plainJson({ ...exists, capabilities: overlay.capabilities, paidTools: overlay.paidTools, ownerOnlyTools: overlay.ownerOnlyTools }))
      return final
    }
    const tmp = join(rootDir(), id, `.stage-${randomBytes(6).toString("hex")}`)
    await rm(tmp, { recursive: true, force: true })
    try {
      await mkdir(join(tmp, ".claude-plugin"), { recursive: true })
      await writeFile(join(tmp, ".claude-plugin", "plugin.json"), plainJson({ name: id, version: parsed.meta.version ?? undefined, description: parsed.meta.description }))
      await writeFile(join(tmp, ".mcp.json"), plainJson({ mcpServers: Object.fromEntries(parsed.servers.map((server) => [server.name, { type: "http", url: server.url }])) }))
      for (const skill of parsed.skills) for (const [rel, bytes] of skill.files) {
        const target = join(tmp, "skills", skill.name, rel)
        await mkdir(join(target, ".."), { recursive: true })
        await writeFile(target, bytes)
      }
      if (parsed.iconPath && parsed.iconBytes) { await mkdir(join(tmp, "assets"), { recursive: true }); await writeFile(join(tmp, parsed.iconPath), parsed.iconBytes) }
      const info: ExtInfo = {
        meta: { id, name: parsed.meta.name, description: parsed.meta.description, version: parsed.meta.version, format: parsed.meta.format, homepage: parsed.meta.homepage, iconFile: parsed.iconPath },
        servers: parsed.servers, unsupported: parsed.unsupported, capabilities: overlay.capabilities, paidTools: overlay.paidTools, ownerOnlyTools: overlay.ownerOnlyTools,
        skills: parsed.skills.map((skill) => skill.name), sha256,
      }
      await writeFile(join(tmp, "ext.json"), plainJson(info))
      await rm(final, { recursive: true, force: true })
      await rename(tmp, final)
    } catch (error) {
      await rm(tmp, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    return final
  }

  async function install(stageToken: string): Promise<{ id: string }> {
    sweep()
    const staged = stages.get(stageToken)
    if (!staged) throw new ExtError("bad_manifest", "the preview has expired: open the plugin again")
    stages.delete(stageToken)
    return serial(async () => {
      const id = staged.parsed.meta.id
      const previous = await getInstalledExt(id)
      // A server that is new or moved to another address must not inherit the keys and tokens given to the old one.
      if (previous) {
        const vault = deps.vault ?? getHubVault()
        const kept = new Set(staged.parsed.servers.map(serverKey))
        for (const old of previous.info.servers) if (!kept.has(serverKey(old))) forgetServer(vault, id, old.name)
      }
      const installPath = await writeTree(id, staged)
      const origin: ExtOrigin = { kind: staged.origin.kind, url: staged.origin.url, sha256: staged.sha256, version: staged.parsed.meta.version, format: staged.parsed.meta.format, installedAt: now() }
      try {
        const result = await unpackPlugin(deps.ports(), extOwner(id), installPath, extExtras(id, origin))
        if (result.skipped.length && result.mcp.length < staged.parsed.servers.length) throw new ExtError("bad_manifest", `a server name is already taken: ${result.skipped.join(", ")}`)
      } catch (error) {
        if (!previous) await removeUnpackedPlugin(deps.ports(), extOwner(id)).catch(() => undefined)
        if (!previous || previous.state.installPath !== installPath) await rm(installPath, { recursive: true, force: true }).catch(() => undefined)
        throw error
      }
      // The older versions of the tree go away once the new one is in place.
      for (const entry of await readdir(join(rootDir(), id)).catch(() => [] as string[])) if (entry !== sha12(staged.sha256)) await rm(join(rootDir(), id, entry), { recursive: true, force: true }).catch(() => undefined)
      await (deps.closeConnections ?? ((pluginId) => getPluginHub().closePlugin(pluginId)))(id)
      return { id }
    })
  }

  async function remove(id: string): Promise<void> {
    await serial(async () => {
      const installed = await getInstalledExt(id)
      // Ask the provider to revoke the tokens before the vault is cleared.
      if (!deps.closeConnections) for (const server of installed?.info.servers ?? []) await getPluginHub().disconnect(id, server.name).catch(() => undefined)
      await (deps.closeConnections ?? ((pluginId) => getPluginHub().closePlugin(pluginId)))(id)
      await deps.onRemove?.(id)
      await removeUnpackedPlugin(deps.ports(), extOwner(id))
      // Tokens, registration and keys go with the plugin.
      ;(deps.vault ?? getHubVault()).clear(extOwner(id))
      await rm(join(rootDir(), id), { recursive: true, force: true })
      void installed
    })
  }

  async function setEnabled(id: string, enabled: boolean): Promise<boolean> {
    const installed = await getInstalledExt(id)
    if (!installed) return false
    const done = await setPluginEnabled(deps.ports(), extOwner(id), enabled, extExtras(id))
    if (!enabled) await (deps.closeConnections ?? ((pluginId) => getPluginHub().closePlugin(pluginId)))(id)
    return done
  }

  async function checkUpdate(id: string): Promise<UpdateCheck> {
    const installed = await getInstalledExt(id)
    if (!installed) throw new ExtError("bad_manifest", "not installed")
    const url = installed.state.origin?.url
    if (!url) throw new ExtError("not_zip", "this plugin came from an uploaded archive: upload the new one")
    const { bytes, sha256, origin } = await acquire({ kind: "url", url })
    const empty = { added: [] as string[], removed: [] as string[], changed: [] as string[] }
    if (sha256 === installed.info.sha256) return { changed: false, newVersion: installed.info.meta.version, stageToken: null, skillsDiff: empty, serversDiff: { added: [], removed: [] } }
    const parsed = await parse(bytes)
    if (parsed.meta.id !== id) throw new ExtError("bad_manifest", "the archive at this address is another plugin now")
    const textOf = async (name: string) => readFile(join(installed.state.installPath, "skills", name, "SKILL.md"), "utf8").catch(() => null)
    const skillsDiff = { added: [] as string[], removed: [] as string[], changed: [] as string[] }
    for (const skill of parsed.skills) {
      const old = await textOf(skill.name)
      if (old === null) skillsDiff.added.push(skill.name)
      else if (old !== skill.text) skillsDiff.changed.push(skill.name)
    }
    for (const name of installed.info.skills) if (!parsed.skills.some((skill) => skill.name === name)) skillsDiff.removed.push(name)
    const oldServers = installed.info.servers.map((server) => `${server.name} ${server.url}`)
    const newServers = parsed.servers.map((server) => `${server.name} ${server.url}`)
    return {
      changed: true, newVersion: parsed.meta.version, stageToken: stage(parsed, sha256, origin), skillsDiff,
      serversDiff: { added: newServers.filter((item) => !oldServers.includes(item)), removed: oldServers.filter((item) => !newServers.includes(item)) },
    }
  }

  return { inspect, install, remove, setEnabled, checkUpdate, overlayFor, stagedCount: () => stages.size }
}

export type ExtInstaller = ReturnType<typeof createExtInstaller>
