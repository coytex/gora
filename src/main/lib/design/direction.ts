/**
 * The brand history (`brand.options/<slug>.json`). There is ONE brand per project (`brand.json`); when the agent writes a new one in its
 * place (`set_brand` with `replace: true`) the brand it replaces is kept here as it was, with `archivedAt`, and only the last
 * `DESIGN_LIMITS.brandHistory` are kept: the oldest is deleted to make room. A history file is never a candidate and nothing picks or
 * restores it; the owner only reads the list. Files of the earlier format (a title, a text rationale, any subset of the identity) read as
 * the oldest entries. Used by the `design` tool (tool-run.ts) under the working copy's design lock.
 */
import { designFilePath, DESIGN_LIMITS, serializeDesignFile, type DesignBrand, type DesignBrandOption } from "../../../shared/design"
import { deleteDesignFile, DesignStoreError, writeDesignFile, type LoadedDesign } from "./store"

export const historyKey = (slug: string): string => `brand-option:${slug}`

/** `yyyymmdd-hhmmss` in UTC: a slug that sorts the way time does. */
export function historySlug(at: number): string {
  const d = new Date(at)
  const p = (n: number, w = 2) => String(n).padStart(w, "0")
  return `${p(d.getUTCFullYear(), 4)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`
}

/** The history entry a brand becomes: the same fields under a history key, plus when it was replaced. */
export function historyEntryOf(brand: DesignBrand, slug: string, at: number): Record<string, unknown> {
  return { ...brand, key: historyKey(slug), archivedAt: at }
}

/** Oldest first: by `archivedAt`, an entry without one (an earlier format) before any that has one, ties by slug. */
export function historyOldestFirst<T extends Pick<DesignBrandOption, "key" | "archivedAt">>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => (a.archivedAt ?? 0) - (b.archivedAt ?? 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/** Newest first, the order the owner reads the list in. */
export const historyNewestFirst = <T extends Pick<DesignBrandOption, "key" | "archivedAt">>(entries: readonly T[]): T[] => historyOldestFirst(entries).reverse()

export interface ArchiveResult {
  /** The key of the new history entry. */
  archived: string
  /** The keys of the entries pushed out to keep the last five (the oldest first). */
  evicted: string[]
}

const historyPaths = (loaded: LoadedDesign): string[] =>
  loaded.files.map((f) => f.path).filter((p) => p.startsWith("brand.options/") && p.endsWith(".json"))

/**
 * Keep the brand in `loaded.brand` as a history entry, first deleting the oldest files so that at most `DESIGN_LIMITS.brandHistory` remain
 * after it (a file that cannot be read counts as the oldest). Does nothing when there is no brand. Call it under the design lock, before the new
 * brand is written: nothing is deleted until the entry has been serialised, and the new brand is only written by the caller after this returns.
 */
export async function archiveBrand(root: string, loaded: LoadedDesign, at: number): Promise<ArchiveResult | null> {
  const brand = loaded.brand
  if (!brand) return null
  const taken = new Set(historyPaths(loaded).map((p) => p.slice("brand.options/".length, -".json".length)))
  let slug = historySlug(at)
  for (let n = 2; taken.has(slug); n++) slug = `${historySlug(at)}-${n}`
  const made = serializeDesignFile("brandOption", historyEntryOf(brand, slug, at))
  if (!made.ok) throw new DesignStoreError("INVALID", `The brand cannot be kept in the history: ${made.issues.slice(0, 3).map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join("; ")}`)

  const valid = new Map(loaded.brandOptions.map((o) => [designFilePath(o.key) ?? "", o]))
  const entries = historyPaths(loaded).map((path) => ({ path, key: valid.get(path)?.key ?? historyKey(path.slice("brand.options/".length, -".json".length)), archivedAt: valid.get(path)?.archivedAt }))
  const room = DESIGN_LIMITS.brandHistory - 1
  const drop = Math.max(entries.length - room, 0)
  const evicted: string[] = []
  // an unreadable file has no date and sorts as the oldest
  for (const old of historyOldestFirst(entries).slice(0, drop)) {
    if (await deleteDesignFile(root, old.path)) evicted.push(old.key)
  }
  const after = { ...loaded, files: loaded.files.filter((f) => !evicted.some((k) => designFilePath(k) === f.path)) }
  await writeDesignFile(root, `brand.options/${slug}.json`, made.text, after)
  return { archived: historyKey(slug), evicted }
}
