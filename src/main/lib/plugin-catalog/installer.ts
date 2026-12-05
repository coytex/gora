/**
 * Runs the install recipes of the plugin catalog (src/shared/plugin-catalog.ts).
 *
 * Only recipes of catalog entries are ever executed (the router takes an entry
 * id, never a recipe). Every external program starts through execFile with an
 * argument array (no shell). A plugin is fetched by the pinned Claude Code CLI
 * (into `~/.claude/plugins`, from the pinned marketplace commit) and then
 * unpacked by Gora (gora-plugins/unpack.ts): its skills go to the shared skills
 * folder, its MCP servers into Gora's MCP registry, so every engine gets them
 * from Gora and not from its own plugin system. Skill recipes use the existing
 * skill installer; MCP recipes register in the same registry.
 *
 * Claude's private-execution attestation scans `~/.claude` and refuses any
 * symbolic link that does not lead into a linked root, so a plugin whose
 * installed tree holds a link is uninstalled again and reported.
 *
 * All effects go through `CatalogPorts`, so tests run the same code with fakes.
 */
import { lstat, readdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import {
  TRUSTED_MARKETPLACES, type CatalogEntry, type CatalogRecipe, type ClaudePluginRecipe, type McpRecipe, type SkillRecipe,
} from "../../../shared/plugin-catalog"
import type { InstallSkillInput, InstallSkillResult } from "../agent-skills/install-skill"
import { CATALOG_OWNER_PREFIX } from "../gora-plugins/owner"
import type { McpRegistry, GoraMcpServer } from "../gora-plugins/mcp-registry"
import type { PluginState } from "../gora-plugins/state"
import { removeUnpackedPlugin, unpackPlugin, type UnpackPorts } from "../gora-plugins/unpack"

export type CatalogErrorCode = "cli-missing" | "network" | "symlink" | "refused" | "failed"

export class CatalogError extends Error {
  constructor(readonly code: CatalogErrorCode, readonly detail = "") {
    super(detail ? `${code}: ${detail}` : code)
    this.name = "CatalogError"
  }
}

export interface CatalogPorts {
  /** Starts a program with an argument array; resolves with stdout, rejects with the program's stderr in `message`. */
  run(file: string, args: readonly string[]): Promise<string>
  claudeBinary(): string
  /** `~/.claude/plugins` */
  claudePluginsDir(): string
  /** `~/.claude/skills`: the shared skills folder or a link to it. */
  skillsDir(): string
  ensureSkillLayout(): Promise<unknown>
  installSkill(input: InstallSkillInput): Promise<InstallSkillResult>
  /** Turns a legacy `enabledPlugins` array of settings.json into the object the Claude Code CLI reads and writes. */
  migrateEnabledPlugins(): Promise<void>
  /** Gora's MCP registry: the one place plugin MCP servers are written. */
  mcp: McpRegistry
  /** The plugins Gora manages (on/off, native loader). */
  state: PluginState
  /** Sets Claude Code's own loader for a plugin (settings.json `enabledPlugins`). */
  setNative(source: string, native: boolean): Promise<void>
  /** The values the owner gave a plugin's variables: which are set, and removal when the plugin goes. */
  variables: { names(source: string): string[]; clear(source: string): void }
}

const unpackPorts = (ports: CatalogPorts): UnpackPorts => ({ skillsDir: ports.skillsDir, ensureSkillLayout: ports.ensureSkillLayout, mcp: ports.mcp, state: ports.state, setNative: ports.setNative, clearVariables: (source) => ports.variables.clear(source) })

export type PartState = "absent" | "installed" | "outdated" | "conflict"

export interface InstalledClaudePlugin {
  version?: string
  installPath?: string
  gitCommitSha?: string
}

/** `~/.claude/plugins/installed_plugins.json`, what `claude plugin install` records: `name@marketplace` -> record (user scope first). */
export async function readInstalledClaudePlugins(pluginsDir: string): Promise<Map<string, InstalledClaudePlugin>> {
  const found = new Map<string, InstalledClaudePlugin>()
  try {
    const parsed = JSON.parse(await readFile(join(pluginsDir, "installed_plugins.json"), "utf8")) as { plugins?: Record<string, unknown> }
    for (const [id, records] of Object.entries(parsed.plugins ?? {})) {
      const list = (Array.isArray(records) ? records : [records]).filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
      const record = list.find((item) => item.scope === "user") ?? list[0]
      if (!record) continue
      found.set(id, {
        version: typeof record.version === "string" ? record.version : undefined,
        installPath: typeof record.installPath === "string" ? record.installPath : undefined,
        gitCommitSha: typeof record.gitCommitSha === "string" ? record.gitCommitSha : undefined,
      })
    }
  } catch { /* no file: nothing installed */ }
  return found
}

/** Snapshot of what is installed, read once per status pass. */
export interface InstallSnapshot {
  claudePlugins: Map<string, InstalledClaudePlugin>
  /** MCP registry: server name -> owner */
  mcpOwners: Map<string, string>
  /** skill folder name -> recorded source (null: a skill that Gora did not install) */
  skills: Map<string, { repo?: string; commit?: string | null } | null>
}

export async function readInstallSnapshot(ports: CatalogPorts, skillNames: Iterable<string>): Promise<InstallSnapshot> {
  const [claudePlugins, servers] = await Promise.all([
    readInstalledClaudePlugins(ports.claudePluginsDir()),
    ports.mcp.list().catch(() => [] as GoraMcpServer[]),
  ])
  const skills = new Map<string, { repo?: string; commit?: string | null } | null>()
  for (const name of new Set(skillNames)) {
    const dir = join(ports.skillsDir(), name)
    if (!(await lstat(join(dir, "SKILL.md")).then(() => true, () => false))) continue
    const source = await readFile(join(dir, ".gora-source.json"), "utf8").then((text) => JSON.parse(text) as { repo?: string; commit?: string | null }, () => null)
    skills.set(name, source)
  }
  return { claudePlugins, mcpOwners: new Map(servers.map((server) => [server.name, server.owner])), skills }
}

/** An MCP recipe is installed when the registry holds its server under this entry; another owner's server of that name is a conflict. */
function mcpState(entry: CatalogEntry, recipe: McpRecipe, snapshot: InstallSnapshot): PartState {
  const owner = snapshot.mcpOwners.get(recipe.name)
  if (owner === undefined) return "absent"
  return owner === `${CATALOG_OWNER_PREFIX}${entry.id}` ? "installed" : "conflict"
}

/** State of one recipe. A plugin or skill whose recorded version/commit differs from the catalog's is outdated. */
export function recipeState(entry: CatalogEntry, recipe: CatalogRecipe, snapshot: InstallSnapshot): PartState {
  if (recipe.kind === "claude-plugin") {
    const record = snapshot.claudePlugins.get(`${recipe.plugin}@${recipe.marketplace}`)
    if (!record) return "absent"
    return entry.version && record.version && record.version !== entry.version ? "outdated" : "installed"
  }
  if (recipe.kind === "skill") {
    if (!snapshot.skills.has(recipe.name)) return "absent"
    const source = snapshot.skills.get(recipe.name)
    // Without a record of ours, or from another repository, the folder is somebody else's.
    if (source?.repo !== recipe.repo) return "conflict"
    return source?.commit && source.commit !== recipe.commit ? "outdated" : "installed"
  }
  return mcpState(entry, recipe, snapshot)
}

export type EntryState = "absent" | "installed" | "outdated" | "conflict"

/** Every recipe installed: installed; none: absent; anything else (partly installed, or an older pin) can be completed by installing again: outdated. */
export function entryState(entry: CatalogEntry, snapshot: InstallSnapshot): EntryState {
  const states = entry.recipes.map((recipe) => recipeState(entry, recipe, snapshot))
  if (states.includes("conflict")) return "conflict"
  if (states.every((state) => state === "installed")) return "installed"
  if (states.every((state) => state === "absent")) return "absent"
  return "outdated"
}

// ---- executing recipes ------------------------------------------------------------------------------------------

/** A directory tree with any symbolic link, which Claude's attestation would refuse (first link found, or null). */
export async function findSymlink(dir: string, limit = 200_000): Promise<string | null> {
  let seen = 0
  const walk = async (path: string): Promise<string | null> => {
    for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
      if (++seen > limit) return null
      const full = join(path, entry.name)
      if (entry.isSymbolicLink()) return full
      if (entry.isDirectory() && entry.name !== ".git") {
        const inner = await walk(full)
        if (inner) return inner
      }
    }
    return null
  }
  return walk(dir)
}

function classify(error: unknown): CatalogError {
  if (error instanceof CatalogError) return error
  const text = error instanceof Error ? error.message : String(error)
  if (/ENOENT|not found|spawn/i.test(text) && /claude|codex|spawn/i.test(text)) return new CatalogError("cli-missing")
  if (/ENOTFOUND|ECONNRE|ETIMEDOUT|timed out|Could not resolve|unable to access|network/i.test(text)) return new CatalogError("network")
  return new CatalogError("failed", text.replace(/\s+/g, " ").slice(0, 160))
}

const MARKETPLACES_DIR = "marketplaces"

/** Claude CLI runs one at a time: two installs would race on installed_plugins.json and settings.json. */
let cliQueue: Promise<unknown> = Promise.resolve()
function oneCliAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = cliQueue.then(task, task)
  cliQueue = run.catch(() => undefined)
  return run
}

const sameRepo = (url: string, repo: string) => new RegExp(`^(https://github\\.com/|git@github\\.com:)${repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\.git)?/?$`, "i").test(url.trim())

/**
 * The marketplace under `name` must be the trusted repository: the registry
 * entry (`known_marketplaces.json`) and the clone's git remote both say so.
 * Anything else registered under that name (an agent added it, or the file was
 * edited) is removed and added again from the trusted source.
 */
export async function ensureTrustedMarketplace(ports: CatalogPorts, name: ClaudePluginRecipe["marketplace"]): Promise<string> {
  const claude = ports.claudeBinary()
  const trusted = TRUSTED_MARKETPLACES[name]
  const dir = join(ports.claudePluginsDir(), MARKETPLACES_DIR, name)
  const registry = await readFile(join(ports.claudePluginsDir(), "known_marketplaces.json"), "utf8").then((text) => JSON.parse(text) as Record<string, { source?: { source?: string; repo?: string } }>, () => ({}) as Record<string, { source?: { source?: string; repo?: string } }>)
  const known = registry[name]
  let trustedNow = known?.source?.source === "github" && known.source.repo === trusted
  if (trustedNow) trustedNow = await ports.run("git", ["-C", dir, "remote", "get-url", "origin"]).then((url) => sameRepo(url, trusted), () => false)
  if (known && !trustedNow) await ports.run(claude, ["plugin", "marketplace", "remove", name])
  if (!known || !trustedNow) await ports.run(claude, ["plugin", "marketplace", "add", trusted])
  return dir
}

/**
 * Puts the marketplace clone on the pinned commit, with the tree exactly as that commit has it (the CLI
 * installs whatever the clone's files list): HEAD at the pin, local changes reset, untracked and ignored
 * files cleaned, and `git status` empty, or nothing is installed.
 */
async function pinMarketplace(ports: CatalogPorts, dir: string, commit: string): Promise<void> {
  const head = async () => (await ports.run("git", ["-C", dir, "rev-parse", "HEAD"])).trim()
  if ((await head()) !== commit) {
    await ports.run("git", ["-C", dir, "fetch", "--quiet", "--depth", "1", "origin", commit])
    await ports.run("git", ["-C", dir, "checkout", "--quiet", "--detach", commit])
  }
  if ((await head()) !== commit) throw new CatalogError("refused", "marketplace is not at the pinned commit")
  await ports.run("git", ["-C", dir, "reset", "--hard", "--quiet", commit])
  await ports.run("git", ["-C", dir, "clean", "-fdxq"])
  if ((await ports.run("git", ["-C", dir, "status", "--porcelain"])).trim() !== "") throw new CatalogError("refused", "marketplace clone is modified")
}

/** Pinned commits of the marketplaces the catalog was built from, by marketplace name. */
export type MarketplacePins = Readonly<Record<string, string>>

async function installClaudePlugin(ports: CatalogPorts, entry: CatalogEntry, recipe: ClaudePluginRecipe, pins: MarketplacePins, reinstall: boolean): Promise<void> {
  const claude = ports.claudeBinary()
  const id = `${recipe.plugin}@${recipe.marketplace}`
  const pinned = pins[recipe.marketplace]
  if (!pinned) throw new CatalogError("refused", "no pinned marketplace commit")
  await oneCliAtATime(async () => {
    await ports.migrateEnabledPlugins()
    const dir = await ensureTrustedMarketplace(ports, recipe.marketplace)
    await pinMarketplace(ports, dir, pinned)
    // An update is a fresh install from the pinned clone, never a pull of whatever is newest.
    if (reinstall) await ports.run(claude, ["plugin", "uninstall", "--scope", "user", id]).catch(() => undefined)
    const out = await ports.run(claude, ["plugin", "install", "--json", "--scope", "user", id])
    const line = out.trim().split("\n").filter(Boolean).at(-1) ?? "{}"
    let outcome: { outcome?: string; message?: string } = {}
    try { outcome = JSON.parse(line) } catch { /* judged below */ }
    if (outcome.outcome !== "ok") throw new CatalogError("refused", outcome.message ?? "")
    const record = (await readInstalledClaudePlugins(ports.claudePluginsDir())).get(id)
    const link = record?.installPath ? await findSymlink(record.installPath) : null
    if (link || record?.gitCommitSha !== entry.commit) {
      await ports.run(claude, ["plugin", "uninstall", "--scope", "user", id]).catch(() => undefined)
      throw link ? new CatalogError("symlink", id) : new CatalogError("refused", `installed ${record?.gitCommitSha ?? "unknown"}, pinned ${entry.commit}`)
    }
    // Gora takes the plugin over: its parts now reach every engine from Gora, and Claude's own loader stays off unless it has hooks.
    try {
      await unpackPlugin(unpackPorts(ports), `${recipe.marketplace}:${recipe.plugin}`, record!.installPath!)
    } catch (error) {
      await removeUnpackedPlugin(unpackPorts(ports), `${recipe.marketplace}:${recipe.plugin}`).catch(() => undefined)
      await ports.run(claude, ["plugin", "uninstall", "--scope", "user", id]).catch(() => undefined)
      throw error
    }
  })
}

async function installSkill(ports: CatalogPorts, recipe: SkillRecipe): Promise<void> {
  // Replace only what the catalog installed itself: a same-named skill of the owner's, or from another repository, stays.
  const dir = join(ports.skillsDir(), recipe.name)
  if (await lstat(dir).then(() => true, () => false)) {
    const source = await readFile(join(dir, ".gora-source.json"), "utf8").then((text) => JSON.parse(text) as { repo?: string }, () => null)
    if (source?.repo !== recipe.repo) throw new CatalogError("refused", `skill "${recipe.name}" already exists`)
  }
  const url = `https://github.com/${recipe.repo}/tree/${recipe.commit}/${recipe.path}`
  const result = await ports.installSkill({ url, name: recipe.name, replace: true })
  if (result.status !== "installed") throw new CatalogError("failed", result.status)
  await ports.ensureSkillLayout()
}

const taken = (recipe: McpRecipe) => new CatalogError("refused", `MCP server "${recipe.name}" already exists`)

/** Registers the recipe's server in Gora's MCP registry; a server of that name that belongs to something else is never replaced. */
async function installMcp(ports: CatalogPorts, entry: CatalogEntry, recipe: McpRecipe): Promise<void> {
  const server: GoraMcpServer = {
    name: recipe.name, owner: `${CATALOG_OWNER_PREFIX}${entry.id}`, transport: recipe.transport,
    ...(recipe.transport === "http"
      ? { url: recipe.url!, ...(recipe.bearerTokenEnvVar ? { bearerTokenEnvVar: recipe.bearerTokenEnvVar } : {}) }
      : { command: recipe.command!, args: recipe.args ?? [] }),
  }
  const { refused } = await ports.mcp.register([server])
  if (refused.length) throw taken(recipe)
}

/** Install every recipe of an entry (an outdated one is updated). Stops at the first failure. */
export async function installEntry(ports: CatalogPorts, entry: CatalogEntry, snapshot: InstallSnapshot, pins: MarketplacePins): Promise<void> {
  try {
    for (const recipe of entry.recipes) {
      const state = recipeState(entry, recipe, snapshot)
      if (state === "installed") continue
      if (state === "conflict") throw new CatalogError("refused", `${recipe.kind === "skill" ? recipe.name : entry.id} exists and is not the catalog's`)
      if (recipe.kind === "claude-plugin") await installClaudePlugin(ports, entry, recipe, pins, state === "outdated")
      else if (recipe.kind === "skill") await installSkill(ports, recipe)
      else await installMcp(ports, entry, recipe)
    }
  } catch (error) {
    throw classify(error)
  }
}

/** Remove what the entry's recipes installed. MCP servers are removed only when their config is still the one the recipe writes. */
export async function removeEntry(ports: CatalogPorts, entry: CatalogEntry): Promise<void> {
  try {
    for (const recipe of entry.recipes) {
      if (recipe.kind === "claude-plugin") {
        const id = `${recipe.plugin}@${recipe.marketplace}`
        await removeUnpackedPlugin(unpackPorts(ports), `${recipe.marketplace}:${recipe.plugin}`)
        if ((await readInstalledClaudePlugins(ports.claudePluginsDir())).has(id)) await oneCliAtATime(() => ports.run(ports.claudeBinary(), ["plugin", "uninstall", "--scope", "user", id]))
      } else if (recipe.kind === "skill") {
        const dir = join(ports.skillsDir(), recipe.name)
        const source = await readFile(join(dir, ".gora-source.json"), "utf8").then((text) => JSON.parse(text) as { repo?: string }, () => null)
        // A skill the owner wrote or installed by hand has no record of ours: it stays.
        if (source?.repo === recipe.repo) {
          await rm(dir, { recursive: true, force: true })
          await ports.ensureSkillLayout()
        }
      } else {
        await ports.mcp.unregisterOwner(`${CATALOG_OWNER_PREFIX}${entry.id}`)
      }
    }
  } catch (error) {
    throw classify(error)
  }
}
