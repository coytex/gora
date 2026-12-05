import Database from "better-sqlite3"
import { afterEach, describe, expect, it } from "vitest"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs"
import { join, resolve } from "path"
import { tmpdir } from "os"

type JournalEntry = {
  idx: number
  when: number
  tag: string
  breakpoints: boolean
}

const repositoryRoot = resolve(process.cwd())
const journal = JSON.parse(
  readFileSync(join(repositoryRoot, "drizzle/meta/_journal.json"), "utf8"),
) as { entries: JournalEntry[] }

const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function createDatabase(): Database.Database {
  const directory = mkdtempSync(join(tmpdir(), "gora-real-migrations-"))
  temporaryDirectories.push(directory)
  const sqlite = new Database(join(directory, "test.db"))
  sqlite.exec("PRAGMA foreign_keys = ON")
  return sqlite
}

function migrateThrough(sqlite: Database.Database, lastIndex = Number.POSITIVE_INFINITY) {
  let migrationsFolder = join(repositoryRoot, "drizzle")
  if (Number.isFinite(lastIndex)) {
    migrationsFolder = mkdtempSync(join(tmpdir(), "gora-migration-slice-"))
    temporaryDirectories.push(migrationsFolder)
    mkdirSync(join(migrationsFolder, "meta"), { recursive: true })
    const entries = journal.entries.filter((entry) => entry.idx <= lastIndex)
    writeFileSync(
      join(migrationsFolder, "meta/_journal.json"),
      JSON.stringify({ version: "7", dialect: "sqlite", entries }),
    )
    for (const entry of entries) {
      copyFileSync(
        join(repositoryRoot, "drizzle", `${entry.tag}.sql`),
        join(migrationsFolder, `${entry.tag}.sql`),
      )
    }
  }

  migrate(drizzle(sqlite), { migrationsFolder })
}

function expectFinalSchema(sqlite: Database.Database): void {
  const tables = sqlite
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table'
         AND name IN (
           'people', 'memory_nodes', 'person_links',
           'workspace_objects', 'workspace_suggestions',
           'workspace_extraction_jobs', 'workspace_activity',
           'workspace_legacy_board_imports', 'workspace_runtime_events',
           'workspace_memory_bindings', 'workspace_memory_recall_cache',
           'workspace_memory_capture_outbox', 'workspace_memory_sync_audit'
         )
       ORDER BY name`,
    )
    .all()
    .map((row: unknown) => (row as { name: string }).name)
  expect(tables).toEqual([
    "memory_nodes",
    "people",
    "person_links",
    "workspace_activity",
    "workspace_extraction_jobs",
    "workspace_legacy_board_imports",
    "workspace_memory_bindings",
    "workspace_memory_capture_outbox",
    "workspace_memory_recall_cache",
    "workspace_memory_sync_audit",
    "workspace_objects",
    "workspace_runtime_events",
    "workspace_suggestions",
  ])

  const peopleColumns = sqlite
    .prepare("PRAGMA table_info('people')")
    .all()
    .map((row: unknown) => (row as { name: string }).name)
  expect(peopleColumns).toContain("memory_node_id")
  expect(peopleColumns).toContain("profile")
  const extractionColumns = sqlite
    .prepare("PRAGMA table_info('workspace_extraction_jobs')")
    .all()
    .map((row: unknown) => (row as { name: string }).name)
  expect(extractionColumns).toEqual(
    expect.arrayContaining([
      "engine",
      "user_text",
      "assistant_text",
      "tool_results",
      "turn_completed_at",
    ]),
  )
  const subChatColumns = sqlite
    .prepare("PRAGMA table_info('sub_chats')")
    .all()
    .map((row: unknown) => (row as { name: string }).name)
  expect(subChatColumns).toContain("message_revision")
  const suggestionColumns = sqlite
    .prepare("PRAGMA table_info('workspace_suggestions')")
    .all()
    .map((row: unknown) => (row as { name: string }).name)
  expect(suggestionColumns).toContain("idempotency_key")
  const boardColumns = sqlite
    .prepare("PRAGMA table_info('workspace_boards')")
    .all()
    .map((row: unknown) => (row as { name: string }).name)
  expect(boardColumns).toContain("is_default")
}

async function prepareCompatibility(sqlite: Database.Database): Promise<void> {
  const helperPath = join(
    repositoryRoot,
    "src/main/lib/db/migration-compatibility.ts",
  )
  expect(existsSync(helperPath), "migration compatibility helper").toBe(true)
  const modulePath = "../../db/migration-compatibility"
  const { prepareMigrationCompatibility } = await import(modulePath)
  prepareMigrationCompatibility(sqlite)
}

function createPartialRuntimeLifeSchema(sqlite: Database.Database): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS chat_modes (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      system_prompt text DEFAULT '' NOT NULL,
      sort_order integer DEFAULT 0 NOT NULL,
      created_at integer,
      updated_at integer
    );
    CREATE TABLE IF NOT EXISTS memory_nodes (
      id text PRIMARY KEY NOT NULL,
      mode_id text,
      kind text DEFAULT 'fact' NOT NULL,
      title text NOT NULL,
      content text DEFAULT '' NOT NULL,
      summary text,
      tags text DEFAULT '[]' NOT NULL,
      meta text DEFAULT '{}' NOT NULL,
      importance integer DEFAULT 0 NOT NULL,
      created_at integer,
      updated_at integer,
      FOREIGN KEY (mode_id) REFERENCES chat_modes(id) ON DELETE set null
    );
    CREATE INDEX IF NOT EXISTS memory_nodes_mode_id_idx
      ON memory_nodes (mode_id);
  `)
  sqlite.exec(
    "ALTER TABLE people ADD COLUMN memory_node_id text REFERENCES memory_nodes(id) ON DELETE set null",
  )
}

function createLegacy0014PeopleSchema(sqlite: Database.Database): void {
  sqlite.exec(`
    CREATE TABLE people (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      relationship text DEFAULT 'other' NOT NULL,
      email text,
      phone text,
      notes text DEFAULT '' NOT NULL,
      tags text DEFAULT '[]' NOT NULL,
      importance integer DEFAULT 1 NOT NULL,
      last_contact_at integer,
      next_follow_up_at integer,
      created_at integer,
      updated_at integer
    );
    CREATE INDEX people_next_follow_up_at_idx
      ON people (next_follow_up_at);
    CREATE TABLE person_interactions (
      id text PRIMARY KEY NOT NULL,
      person_id text NOT NULL,
      type text DEFAULT 'note' NOT NULL,
      summary text DEFAULT '' NOT NULL,
      happened_at integer NOT NULL,
      created_at integer,
      FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE cascade
    );
    CREATE INDEX person_interactions_person_id_idx
      ON person_interactions (person_id);
  `)
  sqlite
    .prepare(
      "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
    )
    .run("legacy-0014", 1_785_350_065_605)
}

describe("real Drizzle migration chain", () => {
  it("keeps every journal timestamp strictly monotonic", () => {
    for (let index = 1; index < journal.entries.length; index += 1) {
      expect(journal.entries[index].when).toBeGreaterThan(
        journal.entries[index - 1].when,
      )
    }
  })

  it("migrates a fresh database through the recovery/import guard migration", () => {
    const sqlite = createDatabase()
    migrateThrough(sqlite)
    expectFinalSchema(sqlite)
    sqlite.close()
  })

  it("upgrades a database stopped at the full real 0013 chain", async () => {
    const sqlite = createDatabase()
    migrateThrough(sqlite, 13)

    await prepareCompatibility(sqlite)
    migrateThrough(sqlite)

    expectFinalSchema(sqlite)
    expect(
      (
        sqlite
          .prepare("SELECT COUNT(*) AS count FROM __drizzle_migrations")
          .get() as { count: number }
      ).count,
    ).toBe(journal.entries.length)
    sqlite.close()
  })

  it("upgrades when runtime already created part of the life schema", async () => {
    const sqlite = createDatabase()
    migrateThrough(sqlite, 13)
    createLegacy0014PeopleSchema(sqlite)
    createPartialRuntimeLifeSchema(sqlite)

    await prepareCompatibility(sqlite)
    migrateThrough(sqlite)
    migrateThrough(sqlite)

    expectFinalSchema(sqlite)
    sqlite.close()
  })
})
