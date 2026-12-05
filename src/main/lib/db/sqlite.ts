/**
 * The one place a profile SQLite connection is opened and configured:
 * pragmas (WAL, foreign keys, synchronous=NORMAL, a 5 s busy timeout) and the
 * `unicode_lower()` function `unicodeLikeSql` relies on, because SQLite's own
 * lower()/LIKE fold ASCII only (Cyrillic etc. need this).
 */
import Database from "better-sqlite3"

/** Register the SQL functions Gora's queries use on any handle (file or :memory:). */
export function registerSqliteFunctions(sqlite: Database.Database): void {
  sqlite.function(
    "unicode_lower",
    { deterministic: true },
    (value: unknown) => (typeof value === "string" ? value.toLowerCase() : (value as null)),
  )
}

/** Apply the profile database pragmas. */
export function applySqlitePragmas(sqlite: Database.Database): void {
  sqlite.pragma("journal_mode = WAL")
  sqlite.pragma("foreign_keys = ON")
  sqlite.pragma("synchronous = NORMAL")
  sqlite.pragma("busy_timeout = 5000")
}

/** Open `path` (or ":memory:") with the profile pragmas and functions. */
export function openSqlite(path: string): Database.Database {
  const sqlite = new Database(path)
  applySqlitePragmas(sqlite)
  registerSqliteFunctions(sqlite)
  return sqlite
}
