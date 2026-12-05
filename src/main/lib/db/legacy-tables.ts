/**
 * Startup cleanup of tables whose code is gone. Old migrations still create
 * them in a fresh database, and existing databases carry them; no migration
 * drops them blindly. Instead, after the migrations have run, each listed
 * table is dropped only when it is empty and nothing live still depends on
 * it; otherwise it is kept and the reason is logged. Running it again is a
 * no-op for the tables already gone.
 */
import type Database from "better-sqlite3"

/**
 * Children before parents, so a parent's foreign-key dependants are gone when
 * its turn comes. Every table here has 0 rows on the owner's profile
 * (checked read-only on 2026-11-01) except `claude_code_credentials`, whose
 * one row `migrateLegacyClaudeCredential` removes at the start before this
 * step runs.
 */
export const LEGACY_TABLES_PENDING_DROP: readonly string[] = [
  // Workspace boards (0022; the board feature was removed).
  "workspace_board_edges",
  "workspace_board_placements",
  "workspace_board_columns",
  "workspace_legacy_board_imports",
  "workspace_boards",
  // Workspace memory mapping (0030; the external memory gateway was removed).
  "workspace_memory_capture_outbox",
  "workspace_memory_recall_cache",
  "workspace_memory_sync_audit",
  "workspace_memory_bindings",
  // Autonomous orchestrator (0028/0029; replaced by durable runs).
  "autonomous_approvals",
  "autonomous_checkpoints",
  "autonomous_events",
  "autonomous_leases",
  "autonomous_runs",
  "autonomous_tasks",
  // Control plane (created at runtime by removed code; never in a migration).
  "control_dismissed_plans",
  // The single legacy Claude credential (0004); anthropic_accounts holds the account now.
  "claude_code_credentials",
  // Workspace objects (0021). Still the target of workspace_suggestions.target_object_id,
  // workspace_activity.object_id and the sub_chats guard trigger, so the dependency
  // check keeps it until those tables are rebuilt without the references.
  "workspace_objects",
]

export interface LegacyTableDropReport {
  dropped: string[]
  kept: Array<{ table: string; reason: string }>
  absent: string[]
}

type Sqlite = Pick<Database.Database, "prepare" | "exec">

function tableExists(sqlite: Sqlite, table: string): boolean {
  return Boolean(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table))
}

function rowCount(sqlite: Sqlite, table: string): number {
  return (sqlite.prepare(`SELECT count(*) AS n FROM "${table}"`).get() as { n: number }).n
}

/** Live tables (outside `candidates`) whose foreign keys or triggers still name `table`. */
function liveDependants(sqlite: Sqlite, table: string, candidates: ReadonlySet<string>): string[] {
  const dependants = new Set<string>()
  const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>)
    .map((row) => row.name)
    .filter((name) => !candidates.has(name))
  for (const name of tables) {
    const foreignKeys = sqlite.prepare(`PRAGMA foreign_key_list("${name}")`).all() as Array<{ table: string; from: string }>
    for (const fk of foreignKeys) if (fk.table === table) dependants.add(`${name}.${fk.from}`)
  }
  const mention = new RegExp(`\\b${table}\\b`)
  const triggers = sqlite.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger'").all() as Array<{ name: string; tbl_name: string; sql: string }>
  for (const trigger of triggers) {
    if (!candidates.has(trigger.tbl_name) && mention.test(trigger.sql)) dependants.add(`trigger ${trigger.name}`)
  }
  return [...dependants].sort()
}

/**
 * Drop every listed table that exists, is empty and has no live dependants;
 * keep (and log) the others. Never throws for one table's sake: a failed
 * DROP is reported as kept.
 */
export function dropEmptyLegacyTables(
  sqlite: Sqlite,
  options: { log?: (message: string) => void; tables?: readonly string[] } = {},
): LegacyTableDropReport {
  const log = options.log ?? (() => {})
  const tables = options.tables ?? LEGACY_TABLES_PENDING_DROP
  const candidates = new Set(tables)
  const report: LegacyTableDropReport = { dropped: [], kept: [], absent: [] }
  for (const table of tables) {
    if (!tableExists(sqlite, table)) {
      report.absent.push(table)
      continue
    }
    const rows = rowCount(sqlite, table)
    if (rows > 0) {
      report.kept.push({ table, reason: `${rows} row(s)` })
      continue
    }
    const dependants = liveDependants(sqlite, table, candidates)
    if (dependants.length > 0) {
      report.kept.push({ table, reason: `referenced by ${dependants.join(", ")}` })
      continue
    }
    try {
      sqlite.exec(`DROP TABLE "${table}"`)
      report.dropped.push(table)
    } catch (error) {
      report.kept.push({ table, reason: `drop failed: ${error instanceof Error ? error.message : String(error)}` })
    }
  }
  if (report.dropped.length > 0) log(`[DB] dropped ${report.dropped.length} empty legacy table(s): ${report.dropped.join(", ")}`)
  for (const kept of report.kept) log(`[DB] kept legacy table ${kept.table}: ${kept.reason}`)
  return report
}
