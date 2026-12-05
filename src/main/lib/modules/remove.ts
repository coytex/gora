/**
 * Removing a module: its rows are exported to one JSON file under the server data directory
 * (`module-exports/<id>-<YYYYMMDD-HHMMSS>.json`, owner-only), then deleted in ONE transaction in the order
 * `MODULES[id].tables` lists (children first). The module is turned off by the caller (tRPC `modules.remove`).
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { getSqlite } from "../db"
import { getRuntime } from "../../runtime"
import { MODULES, type ModuleId } from "../../../shared/modules"
import { DAY_ANALYTICS_KEY_PREFIX } from "../life/day-analytics"

type Sqlite = ReturnType<typeof getSqlite>

export interface RemoveModuleOptions {
  /** Directory the `module-exports` folder is created in; default: the server data directory. */
  dataDir?: string
  now?: Date
  version?: string | null
}

export interface RemoveModuleResult {
  exportPath: string | null
  deletedRows: number
  /** Tables of the module that do not exist in this database (skipped). */
  skippedTables: string[]
}

const pad = (n: number) => String(n).padStart(2, "0")
const stamp = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`

/** JSON for blobs and bigints, which JSON cannot carry. */
function jsonValue(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString()
  if (value instanceof Uint8Array) return { $base64: Buffer.from(value).toString("base64") }
  return value
}

function existingTables(sqlite: Sqlite): Set<string> {
  return new Set((sqlite.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map((r) => r.name))
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`

function runtimeInfo(options: RemoveModuleOptions): { dataDir: string; version: string | null } {
  let dataDir = options.dataDir
  let version = options.version ?? null
  if (!dataDir || options.version === undefined) {
    const host = getRuntime().host
    dataDir ??= host.paths.data
    if (options.version === undefined) version = host.version ?? null
  }
  return { dataDir: dataDir!, version }
}

export async function removeModuleData(id: ModuleId, sqlite: Sqlite = getSqlite(), options: RemoveModuleOptions = {}): Promise<RemoveModuleResult> {
  const spec = MODULES[id]
  if (!spec.removable) throw new Error(`The ${id} module can only be turned off.`)
  const present = existingTables(sqlite)
  const skippedTables = spec.tables.filter((t) => !present.has(t))
  const tables = spec.tables.filter((t) => present.has(t))

  const exported: Record<string, unknown[]> = {}
  /** Extra rows removed with the module: (table, where clause). */
  const extra: Array<{ table: string; where: string; params: unknown[] }> = []

  if (id === "finance" && present.has("reminders")) {
    // Payment reminders the finance module manages for liabilities (liability_id).
    extra.push({ table: "reminders", where: `liability_id IS NOT NULL OR source = 'finance'`, params: [] })
  }
  if (id === "analytics" && present.has("hub_runtime")) {
    extra.push({ table: "hub_runtime", where: `substr(key, 1, ?) = ?`, params: [DAY_ANALYTICS_KEY_PREFIX.length, DAY_ANALYTICS_KEY_PREFIX] })
  }

  for (const table of tables) exported[table] = sqlite.prepare(`SELECT * FROM ${quote(table)}`).all()
  for (const e of extra) {
    const key = e.table === "hub_runtime" ? "analytics_cache" : e.table
    exported[key] = sqlite.prepare(`SELECT * FROM ${quote(e.table)} WHERE ${e.where}`).all(...e.params)
  }

  const now = options.now ?? new Date()
  const { dataDir, version } = runtimeInfo(options)
  const dir = join(dataDir, "module-exports")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const exportPath = join(dir, `${id}-${stamp(now)}.json`)
  const payload = { module: id, exportedAt: now.toISOString(), ...(version ? { gora: version } : {}), tables: exported }
  writeFileSync(exportPath, JSON.stringify(payload, jsonValue, 2), { mode: 0o600 })
  chmodSync(exportPath, 0o600)

  const run = sqlite.transaction(() => {
    let deleted = 0
    for (const e of extra) deleted += sqlite.prepare(`DELETE FROM ${quote(e.table)} WHERE ${e.where}`).run(...e.params).changes
    for (const table of tables) deleted += sqlite.prepare(`DELETE FROM ${quote(table)}`).run().changes
    return deleted
  })
  const deletedRows = run()
  return { exportPath, deletedRows, skippedTables }
}
