/**
 * The catalog of the official Claude Code marketplace, built from a checkout of it. The script
 * (scripts/build-plugin-catalog.ts), the in-app refresh and the tests all use this one builder, and what each plugin brings is
 * counted by the same reader the runtime uses (gora-plugins/parts.ts): a card never promises what Gora does not run.
 */
import { readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { buildClaudeEntries, type CatalogEntry, type CatalogFile, type EntryContents, type MarketplacePluginJson } from "../../../shared/plugin-catalog"
import { partCounts, readPluginParts } from "../gora-plugins/parts"

/** What the plugin installed in `dir` brings, as the catalog stores it. */
export async function catalogContents(dir: string): Promise<EntryContents> {
  const counts = partCounts(await readPluginParts(dir))
  return { skills: counts.skills, commands: counts.commands, agents: counts.agents, hooks: counts.hooks, mcp: counts.mcp, ...(counts.hooksUnsupported ? { hooksUnsupported: true } : {}), ...(counts.hooksSkipped ? { hooksSkipped: counts.hooksSkipped } : {}), ...(counts.mcpSkipped ? { mcpSkipped: counts.mcpSkipped } : {}), ...(counts.variables ? { variables: counts.variables } : {}) }
}

/** The contents of every marketplace-local plugin (`./path` sources), read from its folder; a folder that is not there is unknown (undefined). */
export async function localContents(marketplaceDir: string, plugins: ReadonlyArray<{ source?: unknown }>): Promise<Map<string, EntryContents | undefined>> {
  const contents = new Map<string, EntryContents | undefined>()
  for (const plugin of plugins) {
    if (typeof plugin.source !== "string" || !plugin.source.startsWith("./") || plugin.source.includes("..")) continue
    const folder = join(marketplaceDir, plugin.source)
    contents.set(plugin.source, (await stat(folder).then((info) => info.isDirectory(), () => false)) ? await catalogContents(folder) : undefined)
  }
  return contents
}

export interface BuiltCatalog { file: CatalogFile; dropped: Array<[string, string]> }

/** The generated catalog file for the marketplace checked out in `marketplaceDir` at `commit`. */
export async function buildClaudeCatalog(input: { marketplaceDir: string; commit: string; ru?: Record<string, string>; generatedAt: string; repoOk?: (repo: string) => boolean }): Promise<BuiltCatalog> {
  const json = JSON.parse(await readFile(join(input.marketplaceDir, ".claude-plugin", "marketplace.json"), "utf8")) as { plugins?: MarketplacePluginJson[] }
  const plugins = json.plugins ?? []
  const contents = await localContents(input.marketplaceDir, plugins)
  const { entries, dropped } = buildClaudeEntries({
    marketplaceName: "claude-plugins-official", marketplaceCommit: input.commit, plugins, ...(input.ru ? { ru: input.ru } : {}),
    contentsOf: (source) => contents.get(source), ...(input.repoOk ? { repoOk: input.repoOk } : {}),
  })
  const file: CatalogFile = {
    generatedAt: input.generatedAt,
    marketplaces: [{ name: "claude-plugins-official", repo: "anthropics/claude-plugins-official", commit: input.commit, source: "https://github.com/anthropics/claude-plugins-official" }],
    entries: entries as CatalogEntry[],
  }
  return { file, dropped }
}
