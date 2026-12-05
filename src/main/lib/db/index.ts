import type Database from "better-sqlite3"
import { sql, type SQL } from "drizzle-orm"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { join } from "path"
import { existsSync, mkdirSync } from "fs"
import * as schema from "./schema"
import { prepareMigrationCompatibility } from "./migration-compatibility"
import { migrateDatabase } from "./migrate"
import { openSqlite } from "./sqlite"
import { getRuntime } from "../../runtime"
import { migrateLegacyClaudeCredential } from "./legacy-claude-credential"
import { dropEmptyLegacyTables } from "./legacy-tables"

let db: ReturnType<typeof drizzle<typeof schema>> | null = null
let sqlite: Database.Database | null = null
/** Set by closeDatabase(): late callers must not silently reopen the DB. */
let shuttingDown = false

/**
 * Get the database path in the app's user data directory
 */
function getDatabasePath(): string {
  const dataDir = getRuntime().host.paths.data

  // Ensure data directory exists
  if (!existsSync(dataDir)) {
    mkdirSync(dataDir, { recursive: true })
  }

  return join(dataDir, "agents.db")
}

/**
 * Get the migrations folder path
 * Handles both development and production (packaged) environments
 */
export function getMigrationsPath(): string {
  // Production: migrations bundled in resources; development: <repo>/drizzle.
  return getRuntime().host.resources.migrationsDir
}

/** Absolute path of the local database file. */
export function getLocalDatabasePath(): string {
  return getDatabasePath()
}

/** Case-insensitive LIKE for any script, through the unicode_lower() function registered in initDatabase(). */
export function unicodeLikeSql(column: unknown, pattern: string): SQL {
  return sql`unicode_lower(${column}) LIKE ${pattern.toLowerCase()}`
}

/**
 * Initialize the database with Drizzle ORM
 */
export function initDatabase() {
  if (db) {
    return db
  }
  if (shuttingDown) {
    throw new Error("Database is closed (app shutting down)")
  }
  const dbPath = getDatabasePath()
  console.log(`[DB] Initializing database at: ${dbPath}`)

  // Create SQLite connection (pragmas + unicode_lower in ./sqlite)
  sqlite = openSqlite(dbPath)
  prepareMigrationCompatibility(sqlite)

  // Create Drizzle instance
  db = drizzle(sqlite, { schema })

  // Run migrations
  const migrationsPath = getMigrationsPath()
  console.log(`[DB] Running migrations from: ${migrationsPath}`)

  try {
    migrateDatabase(db, migrationsPath)
    console.log("[DB] Migrations completed")
  } catch (error) {
    console.error("[DB] Migration error:", error)
    throw error
  }

  // Notes live in the diary space «Заметки» since migration 0053; the notes
  // tables are kept untouched (no DROP) and no longer read.

  // The legacy single Claude credential row moves into the account store;
  // its table stays (no DROP) and has no readers left.
  try {
    migrateLegacyClaudeCredential(sqlite, { log: (message) => console.log(message) })
  } catch (err) {
    console.warn("[DB] legacy Claude credential migration skipped:", err)
  }

  // Tables whose code is gone: dropped only when empty and unreferenced,
  // otherwise kept and logged (src/main/lib/db/legacy-tables.ts).
  try {
    dropEmptyLegacyTables(sqlite, { log: (message) => console.log(message) })
  } catch (err) {
    console.warn("[DB] legacy table cleanup skipped:", err)
  }

  // The opt-in asset backfill (GORA_ASSET_BACKFILL=1) runs from
  // openProfileDatabase() in src/main/bootstrap/domain-runtime.ts, after this.

  return db
}

/**
 * Get the database instance
 */
export function getDatabase() {
  if (!db) {
    if (shuttingDown) {
      throw new Error("Database is closed (app shutting down)")
    }
    return initDatabase()
  }
  return db
}

/** Raw better-sqlite3 handle for FTS / PRAGMA / one-off SQL. */
export function getSqlite() {
  if (!sqlite) {
    if (shuttingDown) {
      throw new Error("Database is closed (app shutting down)")
    }
    initDatabase()
  }
  if (!sqlite) throw new Error("Database not initialized")
  return sqlite
}

/**
 * Whether the underlying SQLite connection is currently open.
 *
 * Streaming agent sessions capture a `db` reference for their lifetime; if the
 * connection is closed mid-stream (app quit / dev reload) those captured
 * handles throw "The database connection is not open" on the next write. Save
 * paths should consult this before writing so shutdown stays graceful instead
 * of surfacing an unexpected error and dropping the partial response.
 */
export function isDatabaseOpen(): boolean {
  return sqlite !== null && sqlite.open
}

/**
 * Close the database connection
 */
export function closeDatabase(): void {
  shuttingDown = true
  if (sqlite) {
    sqlite.close()
    sqlite = null
    db = null
    console.log("[DB] Database connection closed")
  }
}

// Re-export schema for convenience
export * from "./schema"
