/**
 * Migration 0054: the tables their modules used to create on first use
 * (voice_settings, voice_clones, voice_vocabulary, api_agent_tokens,
 * api_locked_assistant_tokens) become part of the chain. A fixture database
 * is migrated through the real chain up to 0053, given the tables with the
 * runtime DDL of the modules plus rows shaped like the owner's, then migrated
 * to the end: the rows and the table shapes must be untouched, and a fresh
 * database must end with the same shapes.
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs run src/main/lib/db/__tests__/runtime-tables-migration.test.ts
 */
import Database from "better-sqlite3"
import { migrateDatabase } from "../migrate"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"

type JournalEntry = { idx: number; when: number; tag: string; breakpoints: boolean }

const migrationsRoot = join(resolve(process.cwd()), "drizzle")
const journal = JSON.parse(readFileSync(join(migrationsRoot, "meta/_journal.json"), "utf8")) as { entries: JournalEntry[] }
const RUNTIME_TABLES = ["voice_settings", "voice_clones", "voice_vocabulary", "api_agent_tokens", "api_locked_assistant_tokens"]
const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** The real chain cut after `lastIdx`, in a scratch migrations folder. */
function migrateThrough(sqlite: Database.Database, lastIdx: number) {
  const folder = mkdtempSync(join(tmpdir(), "gora-runtime-tables-slice-"))
  temporaryDirectories.push(folder)
  mkdirSync(join(folder, "meta"), { recursive: true })
  const entries = journal.entries.filter((entry) => entry.idx <= lastIdx)
  writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify({ version: "7", dialect: "sqlite", entries }))
  for (const entry of entries) copyFileSync(join(migrationsRoot, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`))
  migrateDatabase(sqlite, folder)
}

/** The DDL the modules ran before 0054 (verbatim), plus rows like the owner's. */
function createRuntimeTablesTheOldWay(sqlite: Database.Database) {
  sqlite.exec(`CREATE TABLE IF NOT EXISTS voice_settings (
  id TEXT PRIMARY KEY NOT NULL,
  settings TEXT NOT NULL,
  updated_at INTEGER NOT NULL
)`)
  sqlite.exec(`CREATE TABLE IF NOT EXISTS voice_clones (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  gender TEXT NOT NULL,
  pitch_hz REAL,
  duration_sec REAL,
  consent INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
)`)
  sqlite.exec(`CREATE TABLE IF NOT EXISTS voice_vocabulary (
  id TEXT PRIMARY KEY NOT NULL,
  term TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
)`)
  sqlite.exec(`
CREATE TABLE IF NOT EXISTS api_agent_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  scopes TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  last_seen_at INTEGER,
  revoked_at INTEGER
)`)
  sqlite.exec(`
CREATE TABLE IF NOT EXISTS api_locked_assistant_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL,
  sub_chat_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  revoked_at INTEGER
)`)
  sqlite.exec(`
    INSERT INTO voice_settings (id, settings, updated_at) VALUES ('default', '{"asrEngine":"local","ttsEngine":"local","voice":"ru_RU-dmitri-medium"}', 1761900000000);
    INSERT INTO voice_clones (id, name, gender, pitch_hz, duration_sec, consent, created_at) VALUES ('clone-abc123', 'Мой голос', 'male', 118.5, 14.2, 1, 1761900100000);
    INSERT INTO voice_vocabulary (id, term, aliases, created_at) VALUES ('v1', 'Gora', '["Гора"]', 1761900200000);
    INSERT INTO api_agent_tokens (id, name, scopes, token_hash, created_by, created_at, expires_at, last_seen_at, revoked_at)
      VALUES ('t1', 'ci', '["runs:read"]', 'hash-1', 'owner', 1761900300000, NULL, 1761900400000, NULL);
    INSERT INTO api_locked_assistant_tokens (id, device_id, sub_chat_id, token_hash, created_at, last_seen_at, revoked_at)
      VALUES ('l1', 'phone-1', 'sub-1', 'hash-2', 1761900500000, NULL, NULL);
  `)
}

function shapes(sqlite: Database.Database) {
  const out: Record<string, { columns: unknown[]; indexes: unknown[] }> = {}
  for (const table of RUNTIME_TABLES) {
    out[table] = {
      columns: sqlite.prepare(`PRAGMA table_info(${table})`).all(),
      indexes: (sqlite.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string; unique: number; origin: string }>).map((i) => ({
        unique: i.unique,
        origin: i.origin,
        columns: (sqlite.prepare(`PRAGMA index_info(${i.name})`).all() as Array<{ name: string }>).map((c) => c.name),
      })),
    }
  }
  return out
}

function rows(sqlite: Database.Database) {
  return Object.fromEntries(RUNTIME_TABLES.map((table) => [table, sqlite.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]))
}

describe("migration 0054 (runtime tables join the chain)", () => {
  it("keeps the tables and rows of a database whose modules created them at runtime", () => {
    const sqlite = new Database(":memory:")
    migrateThrough(sqlite, 53)
    createRuntimeTablesTheOldWay(sqlite)
    const before = { rows: rows(sqlite), shapes: shapes(sqlite) }
    expect(before.rows.voice_clones).toHaveLength(1)

    migrateDatabase(sqlite, migrationsRoot)

    // Migration 0061 (private projects) adds api_agent_tokens.project_id; everything else must stay as it was.
    const after = rows(sqlite)
    after.api_agent_tokens = after.api_agent_tokens!.map(({ project_id: _project, ...rest }: any) => rest)
    expect(after).toEqual(before.rows)
    const afterShapes = shapes(sqlite)
    afterShapes.api_agent_tokens!.columns = afterShapes.api_agent_tokens!.columns.filter((c: any) => c.name !== "project_id").map((c: any) => ({ ...c, cid: c.cid }))
    expect(afterShapes).toEqual(before.shapes)
    expect(sqlite.prepare("SELECT count(*) AS n FROM __drizzle_migrations").get()).toEqual({ n: journal.entries.length })
    sqlite.close()
  })

  it("creates the same tables in a fresh database, and is replay-safe", () => {
    const fresh = new Database(":memory:")
    migrateDatabase(fresh, migrationsRoot)
    const upgraded = new Database(":memory:")
    migrateThrough(upgraded, 53)
    createRuntimeTablesTheOldWay(upgraded)
    migrateDatabase(upgraded, migrationsRoot)
    expect(shapes(fresh)).toEqual(shapes(upgraded))
    for (const table of RUNTIME_TABLES) expect(fresh.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 })

    const again = readFileSync(join(migrationsRoot, "0054_runtime_tables.sql"), "utf8")
    for (const statement of again.split("--> statement-breakpoint")) if (statement.trim()) upgraded.exec(statement)
    expect(rows(upgraded).voice_settings).toHaveLength(1)
    fresh.close()
    upgraded.close()
  })
})
