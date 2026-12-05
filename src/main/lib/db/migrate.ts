/**
 * The one entry point that runs the Drizzle migration chain. `initDatabase`
 * runs it on the profile database with the runtime's migrations folder; tests
 * run it on in-memory databases with the repository's `drizzle/` folder.
 */
import type Database from "better-sqlite3"
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { resolve } from "node:path"

/** The repository's migrations folder (development and tests; packaged builds use the runtime's). */
export const REPO_MIGRATIONS_DIR = resolve(process.cwd(), "drizzle")

type MigrationTarget = Database.Database | BetterSQLite3Database<Record<string, unknown>>

function isRawHandle(target: MigrationTarget): target is Database.Database {
  return typeof (target as Database.Database).prepare === "function"
}

/** Apply every pending migration of `migrationsFolder` to `target` (a better-sqlite3 handle or a Drizzle instance). */
export function migrateDatabase(target: MigrationTarget, migrationsFolder: string = REPO_MIGRATIONS_DIR): void {
  const db = isRawHandle(target) ? drizzle(target) : target
  migrate(db, { migrationsFolder })
}
