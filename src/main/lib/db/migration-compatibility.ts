type SqliteStatement = {
  get: (...values: unknown[]) => unknown
}

export type MigrationCompatibilityDatabase = {
  exec: (sql: string) => unknown
  prepare?: (sql: string) => unknown
  query?: (sql: string) => unknown
}

function asStatement(value: unknown): SqliteStatement | null {
  if (
    !value ||
    (typeof value !== "object" && typeof value !== "function")
  ) {
    return null
  }
  const get = Reflect.get(value, "get")
  if (typeof get !== "function") return null
  return {
    get: (...values) => Reflect.apply(get, value, values),
  }
}

function statement(
  sqlite: MigrationCompatibilityDatabase,
  sql: string,
): SqliteStatement {
  const prepared = sqlite.prepare ? asStatement(sqlite.prepare(sql)) : null
  if (prepared) return prepared
  const queried = sqlite.query ? asStatement(sqlite.query(sql)) : null
  if (queried) return queried
  throw new Error("SQLite connection does not support prepared statements")
}

function tableExists(
  sqlite: MigrationCompatibilityDatabase,
  table: string,
): boolean {
  return Boolean(
    statement(
      sqlite,
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
    ).get(table),
  )
}

function columnExists(
  sqlite: MigrationCompatibilityDatabase,
  table: string,
  column: string,
): boolean {
  return Boolean(
    statement(
      sqlite,
      "SELECT 1 FROM pragma_table_info(?) WHERE name = ?",
    ).get(table, column),
  )
}

/**
 * Repair columns that older runtime safety-net code may already have created.
 *
 * Drizzle's SQLite migrator compares only the latest journal timestamp. The
 * repaired 0014 migration is replay-safe, while this preflight makes old 0014
 * databases compatible with the idempotent 0018/0020 migrations.
 */
export function prepareMigrationCompatibility(
  sqlite: MigrationCompatibilityDatabase,
): void {
  if (!tableExists(sqlite, "people")) return

  if (!columnExists(sqlite, "people", "memory_node_id")) {
    sqlite.exec(
      "ALTER TABLE people ADD COLUMN memory_node_id text REFERENCES memory_nodes(id) ON DELETE set null",
    )
  }
  if (!columnExists(sqlite, "people", "profile")) {
    sqlite.exec(
      "ALTER TABLE people ADD COLUMN profile text NOT NULL DEFAULT '{}'",
    )
  }
}
