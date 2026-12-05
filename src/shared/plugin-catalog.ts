/**
 * The plugin catalog: one data-driven list of things an agent can be given in
 * one click, with an install recipe per kind of thing.
 *
 *  - `claude-plugin`: a plugin of a pinned Claude Code marketplace, fetched with
 *    `claude plugin install` and then unpacked by Gora;
 *  - `skill`: a skill folder of a GitHub repository at a commit, installed into
 *    the shared `~/.agents/skills`;
 *  - `mcp`: an MCP server registered in Gora's own MCP registry.
 *
 * A plugin installed from the catalog is a Gora plugin: Gora gives its parts to
 * every engine itself (see main/lib/gora-plugins), so no recipe is per engine.
 *
 * Data lives in three JSON files, never in code: `plugin-catalog.curated.json`
 * (hand-written, multi-engine), `plugin-catalog.claude.json` (generated from the
 * official marketplace by scripts/build-plugin-catalog.ts) and
 * `plugin-catalog.ru.json` (Russian text for the generated entries). A curated
 * entry may `replace` a generated one. The catalog is an allow-list: the
 * installer only ever executes recipes found here.
 */
import { z } from "zod"
import curatedJson from "./plugin-catalog.curated.json"
import claudeJson from "./plugin-catalog.claude.json"

/** Marketplaces the installer trusts, by name; each is a pinned GitHub repository. */
export const TRUSTED_MARKETPLACES = { "claude-plugins-official": "anthropics/claude-plugins-official" } as const

export const CATALOG_CATEGORIES = [
  "development", "productivity", "database", "monitoring", "security", "design", "deployment",
  "automation", "learning", "location", "testing", "math", "migration", "other",
] as const
export type CatalogCategory = (typeof CATALOG_CATEGORIES)[number]

const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/
const SAFE_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/
const COMMIT = /^[0-9a-f]{40}$/
const SAFE_PATH = /^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._/-]{1,200}$/
/** Programs an MCP recipe may start: package runners only, with a pinned package. */
export const MCP_LAUNCHERS = ["npx", "uvx"] as const

const claudePluginRecipe = z.object({
  kind: z.literal("claude-plugin"),
  marketplace: z.enum(Object.keys(TRUSTED_MARKETPLACES) as [keyof typeof TRUSTED_MARKETPLACES]),
  plugin: z.string().regex(SAFE_NAME),
}).strict()

const skillRecipe = z.object({
  kind: z.literal("skill"),
  repo: z.string().regex(REPO),
  commit: z.string().regex(COMMIT),
  path: z.string().regex(SAFE_PATH),
  name: z.string().regex(SAFE_NAME),
}).strict()

const mcpRecipe = z.object({
  kind: z.literal("mcp"),
  name: z.string().regex(SAFE_NAME),
  transport: z.enum(["stdio", "http"]),
  command: z.enum(MCP_LAUNCHERS).optional(),
  /** Every package spec must carry a version (`pkg@1.2.3`). */
  args: z.array(z.string().max(300)).max(20).optional(),
  url: z.string().url().startsWith("https://").optional(),
  /** Name of the environment variable that holds a bearer token for an HTTP server. */
  bearerTokenEnvVar: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/).optional(),
  /** Variables the owner has to set (the entry then says «нужен ключ»); never values. */
  env: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/)).optional(),
}).strict().superRefine((recipe, ctx) => {
  const PINNED = /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+@\d[\w.+-]*$/i
  if (recipe.transport === "stdio") {
    if (!recipe.command) ctx.addIssue({ code: "custom", message: "stdio needs a command" })
    // The pinned package sits at a fixed place (`npx -y <pkg>`, `uvx <pkg>`) and no argument is a flag:
    // flags such as `npx -c`, `--registry` or `uvx --from` would run something else.
    const args = recipe.args ?? []
    const at = recipe.command === "npx" ? (args[0] === "-y" ? 1 : -1) : 0
    if (at < 0 || !PINNED.test(args[at] ?? "")) ctx.addIssue({ code: "custom", message: "stdio needs the pinned package (name@version) in its fixed position" })
    if (args.slice(at + 1).some((arg) => arg.startsWith("-"))) ctx.addIssue({ code: "custom", message: "stdio arguments may not be flags" })
  } else if (!recipe.url) ctx.addIssue({ code: "custom", message: "http needs a url" })
})

export const recipeSchema = z.union([claudePluginRecipe, skillRecipe, mcpRecipe])
export type CatalogRecipe = z.infer<typeof recipeSchema>
export type SkillRecipe = z.infer<typeof skillRecipe>
export type McpRecipe = z.infer<typeof mcpRecipe>
export type ClaudePluginRecipe = z.infer<typeof claudePluginRecipe>

export const entrySchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9:._-]{0,80}$/),
  name: z.string().min(1).max(80),
  descriptionRu: z.string().max(400).optional(),
  descriptionEn: z.string().min(1).max(400),
  /** `owner/repo` the entry comes from. */
  repo: z.string().regex(REPO),
  version: z.string().max(40).optional(),
  /** The pinned commit of the source (the marketplace's commit for plugins that live in it). */
  commit: z.string().regex(COMMIT),
  category: z.enum(CATALOG_CATEGORIES),
  needsKey: z.boolean(),
  homepage: z.string().url().startsWith("https://").optional(),
  author: z.string().max(80).optional(),
  license: z.string().max(40).optional(),
  contents: z.object({ skills: z.number(), commands: z.number(), agents: z.number(), hooks: z.number(), mcp: z.number(), hooksUnsupported: z.boolean().optional(), hooksSkipped: z.number().optional(), mcpSkipped: z.number().optional(), variables: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/)).max(40).optional() }).optional(),
  /** Ids of generated entries this one supersedes. */
  replaces: z.array(z.string()).optional(),
  recipes: z.array(recipeSchema).min(1).max(12),
}).strict()
export type CatalogEntry = z.infer<typeof entrySchema>

export const catalogFileSchema = z.object({
  generatedAt: z.string(),
  marketplaces: z.array(z.object({ name: z.string(), repo: z.string(), commit: z.string().regex(COMMIT), source: z.string() })).optional(),
  entries: z.array(entrySchema),
})
export type CatalogFile = z.infer<typeof catalogFileSchema>

export interface PluginCatalog {
  generatedAt: string
  marketplaces: NonNullable<CatalogFile["marketplaces"]>
  entries: CatalogEntry[]
}

/** What an entry installs, as counts: skills, commands, agents, MCP servers and hooks. */
export interface EntryContents {
  skills: number; commands: number; agents: number; hooks: number; mcp: number
  /** Hook files the plugin ships, none of which Gora runs. */
  hooksUnsupported?: boolean
  /** Hooks Gora cannot run (a matcher outside the subset it runs safely). */
  hooksSkipped?: number
  /** MCP servers Gora cannot register. */
  mcpSkipped?: number
  /** Variables the plugin's MCP servers need the owner to set (names only). */
  variables?: string[]
}

/**
 * The contents the catalog knows before an install: the marketplace count of a
 * plugin that lives in the marketplace repository, or what the recipes of a
 * skill or MCP entry bring. A plugin from its own repository has none until it
 * is installed (undefined); the installed folder is then read (gora-plugins/parts).
 */
export function entryContents(entry: CatalogEntry): EntryContents | undefined {
  if (entry.contents) return entry.contents
  if (entry.recipes.some((recipe) => recipe.kind === "claude-plugin")) return undefined
  return {
    skills: entry.recipes.filter((recipe) => recipe.kind === "skill").length, commands: 0, agents: 0, hooks: 0,
    mcp: entry.recipes.filter((recipe) => recipe.kind === "mcp").length,
  }
}

/**
 * Notes about where a part does not work fully. Every part reaches every engine through Gora (skills, commands, agents,
 * MCP servers, and hooks, which Gora's own runner fires). One limit stays: an ACP agent runs most tools itself, so a
 * hook before a tool can refuse it only where the agent asks permission; and hook rules that read the chat transcript need
 * Claude (Gora hands the transcript file to Claude's hooks only).
 */
export function engineNotes(contents: EntryContents | undefined): Array<"acp-pre-tool-hook" | "no-transcript"> {
  return contents && contents.hooks > 0 ? ["acp-pre-tool-hook", "no-transcript"] : []
}

/** Curated entries first-class: generated entries they replace are dropped; ids stay unique; sorted by name. */
export function mergeCatalogs(curated: CatalogFile, generated: CatalogFile): PluginCatalog {
  const replaced = new Set(curated.entries.flatMap((entry) => entry.replaces ?? []))
  const seen = new Set<string>()
  const entries: CatalogEntry[] = []
  for (const entry of [...curated.entries, ...generated.entries.filter((entry) => !replaced.has(entry.id))]) {
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    entries.push(entry)
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, "en"))
  return { generatedAt: generated.generatedAt, marketplaces: generated.marketplaces ?? [], entries }
}

let bundled: PluginCatalog | null = null
/** The catalog shipped with the app, validated once. A malformed file throws at first use (and in the schema test). */
export function bundledPluginCatalog(): PluginCatalog {
  bundled ??= mergeCatalogs(catalogFileSchema.parse(curatedJson), catalogFileSchema.parse(claudeJson))
  return bundled
}

export function entryDescription(entry: CatalogEntry, locale: string): string {
  return locale.startsWith("ru") ? entry.descriptionRu ?? entry.descriptionEn : entry.descriptionEn
}

// ---- generation: the official marketplace -> generated entries ----------------------------------------------------

export interface MarketplacePluginJson {
  name?: unknown
  description?: unknown
  category?: unknown
  version?: unknown
  homepage?: unknown
  author?: { name?: unknown }
  source?: unknown
}

const KEY_HINT = /\b(api[ -]?key|api[ -]?token|access token|personal access token|account|subscription|sign[ -]?in|log[ -]?in|oauth|credentials|license)\b/i

function githubRepoOf(url: unknown): string | null {
  const match = typeof url === "string" ? /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(url) : null
  return match ? `${match[1]}/${match[2]}` : null
}

export interface GeneratedEntriesInput {
  marketplaceName: keyof typeof TRUSTED_MARKETPLACES
  marketplaceCommit: string
  plugins: readonly MarketplacePluginJson[]
  /** name -> Russian text */
  ru?: Readonly<Record<string, string>>
  /** Components of a plugin that lives inside the marketplace repository (by its `./path`). */
  contentsOf?: (localSource: string) => CatalogEntry["contents"] | undefined
  /** Return false for a repository that does not answer. */
  repoOk?: (repo: string) => boolean
}

/**
 * Entries for the marketplace's plugins. A plugin is skipped when the installer
 * would refuse it: `command` sources (they run an arbitrary command), sources
 * outside GitHub, no pinned commit, an unsafe name, an unreachable repository.
 */
export function buildClaudeEntries(input: GeneratedEntriesInput): { entries: CatalogEntry[]; dropped: Array<[string, string]> } {
  const entries: CatalogEntry[] = []
  const dropped: Array<[string, string]> = []
  const marketplaceRepo = TRUSTED_MARKETPLACES[input.marketplaceName]
  for (const plugin of input.plugins) {
    const name = typeof plugin.name === "string" ? plugin.name : ""
    const source = plugin.source as Record<string, unknown> | string | undefined
    let repo: string = marketplaceRepo
    let commit = input.marketplaceCommit
    let contents: CatalogEntry["contents"]
    if (!SAFE_NAME.test(name)) { dropped.push([name, "unsafe name"]); continue }
    if (typeof source === "string") {
      if (!source.startsWith("./") || source.includes("..")) { dropped.push([name, "bad local source"]); continue }
      contents = input.contentsOf?.(source)
    } else if (source && (source.source === "url" || source.source === "git-subdir")) {
      const sourceRepo = githubRepoOf(source.url)
      if (!sourceRepo) { dropped.push([name, "not a github https source"]); continue }
      if (input.repoOk && !input.repoOk(sourceRepo)) { dropped.push([name, "repository unreachable"]); continue }
      if (typeof source.sha !== "string" || !COMMIT.test(source.sha)) { dropped.push([name, "no pinned sha"]); continue }
      repo = sourceRepo
      commit = source.sha
    } else { dropped.push([name, `source kind ${String((source as { source?: unknown } | undefined)?.source ?? "?")}`]); continue }
    const text = String(plugin.description ?? "").replace(/\s+/g, " ").trim() || name
    const category = (CATALOG_CATEGORIES as readonly string[]).includes(String(plugin.category)) ? (plugin.category as CatalogCategory) : "other"
    const homepage = typeof plugin.homepage === "string" && plugin.homepage.startsWith("https://") ? plugin.homepage : undefined
    entries.push({
      id: `claude:${name}`,
      name,
      descriptionEn: text.length > 220 ? `${text.slice(0, 217).trimEnd()}...` : text,
      ...(input.ru?.[name] ? { descriptionRu: input.ru[name] } : {}),
      repo,
      ...(typeof plugin.version === "string" ? { version: plugin.version } : {}),
      commit,
      category,
      needsKey: KEY_HINT.test(text),
      ...(homepage ? { homepage } : {}),
      ...(typeof plugin.author?.name === "string" ? { author: plugin.author.name } : {}),
      ...(contents ? { contents } : {}),
      recipes: [{ kind: "claude-plugin", marketplace: input.marketplaceName, plugin: name }],
    })
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, "en"))
  return { entries, dropped }
}

/**
 * A refreshed catalog is read back from a file the agents' own HOME can reach,
 * so it is held to less than the bundled one: only `claude-plugin` recipes of a
 * trusted marketplace, ids that match their plugin, nothing that could carry a
 * command. (The bundled and curated data may hold skills and MCP servers.)
 */
export const refreshedCatalogSchema = z.object({
  generatedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  marketplaces: z.array(z.object({ name: z.enum(Object.keys(TRUSTED_MARKETPLACES) as [keyof typeof TRUSTED_MARKETPLACES]), repo: z.string(), commit: z.string().regex(COMMIT), source: z.string() }).refine((item) => item.repo === TRUSTED_MARKETPLACES[item.name])).max(4),
  entries: z.array(entrySchema.superRefine((entry, ctx) => {
    const [recipe, ...rest] = entry.recipes
    const plain = rest.length === 0 && recipe?.kind === "claude-plugin" && entry.id === `claude:${recipe.plugin}` && !entry.replaces
    if (!plain) ctx.addIssue({ code: "custom", message: "a refreshed entry is one claude-plugin recipe" })
  })),
}).strict()

/** Pinned marketplace commits by marketplace name, for the installer. */
export function marketplacePins(catalog: PluginCatalog): Record<string, string> {
  return Object.fromEntries(catalog.marketplaces.map((marketplace) => [marketplace.name, marketplace.commit]))
}

export interface InstallDisclosure {
  /** Installing runs code as the agent: plugin hooks, MCP servers, commands, or a plugin whose contents are not known. */
  runsCode: boolean
  /** The contents of a plugin are not known before it is installed. */
  unknown: boolean
  hooks: number
  mcp: number
  commands: number
  skills: number
  agents: number
  /** MCP servers the recipes register: launch command or address. */
  servers: string[]
}

/** What the owner is shown before an install: what runs, or that this is not known. A skill alone is only text. */
export function installDisclosure(entry: CatalogEntry): InstallDisclosure {
  const servers = entry.recipes.flatMap((recipe) => (recipe.kind === "mcp" ? [recipe.transport === "http" ? recipe.url! : [recipe.command, ...(recipe.args ?? [])].join(" ")] : []))
  const plugin = entry.recipes.some((recipe) => recipe.kind === "claude-plugin")
  const contents = entry.contents
  const unknown = plugin && !contents
  const counts = { hooks: contents?.hooks ?? 0, mcp: contents?.mcp ?? 0, commands: contents?.commands ?? 0, skills: contents?.skills ?? 0, agents: contents?.agents ?? 0 }
  const runsCode = servers.length > 0 || unknown || counts.hooks + counts.mcp + counts.commands > 0
  return { runsCode, unknown, ...counts, servers }
}
