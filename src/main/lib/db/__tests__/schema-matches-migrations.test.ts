/**
 * Drizzle is the one schema: a fresh database migrated through the real chain
 * must be exactly what src/main/lib/db/schema describes (tables, columns,
 * types, NOT NULL, defaults, primary keys, indexes, foreign keys, CHECK
 * constraints), and `drizzle-kit generate` against the schema must produce no
 * SQL (the latest snapshot in drizzle/meta equals the schema).
 *
 * better-sqlite3 is built for Electron's ABI, so run with:
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs run src/main/lib/db/__tests__/schema-matches-migrations.test.ts
 */
import Database from "better-sqlite3"
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api"
import { migrateDatabase } from "../migrate"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { dropEmptyLegacyTables, LEGACY_TABLES_PENDING_DROP, type LegacyTableDropReport } from "../legacy-tables"
import * as schema from "../schema"

const migrationsRoot = join(resolve(process.cwd()), "drizzle")

/**
 * Tables a migrated database holds that are not (and cannot be) Drizzle
 * tables: the migrator's own bookkeeping, the FTS5 virtual tables with their
 * shadow tables, and the legacy tables the startup drop step removes once
 * they are empty (src/main/lib/db/legacy-tables.ts, when present).
 */
const VIRTUAL_TABLES = ["agent_experiences_fts", "notes_fts"]
const SHADOW_SUFFIXES = ["_data", "_idx", "_content", "_docsize", "_config"]
function isOutsideSchema(table: string): boolean {
  if (table === "__drizzle_migrations" || table.startsWith("sqlite_")) return true
  if (VIRTUAL_TABLES.includes(table)) return true
  return VIRTUAL_TABLES.some((fts) => SHADOW_SUFFIXES.some((suffix) => table === `${fts}${suffix}`))
}

type SnapshotColumn = { name: string; type: string; primaryKey: boolean; notNull: boolean; autoincrement?: boolean; default?: unknown }
type SnapshotTable = {
  name: string
  columns: Record<string, SnapshotColumn>
  indexes: Record<string, { name: string; columns: string[]; isUnique: boolean; where?: string }>
  foreignKeys: Record<string, { tableFrom: string; tableTo: string; columnsFrom: string[]; columnsTo: string[]; onDelete?: string; onUpdate?: string }>
  compositePrimaryKeys: Record<string, { name: string; columns: string[] }>
  uniqueConstraints: Record<string, { name: string; columns: string[] }>
  checkConstraints?: Record<string, { name: string; value: string }>
}
type Snapshot = { id: string; prevId: string; tables: Record<string, SnapshotTable> }

/** One canonical shape for a table, from either side, so the diff is a plain deep-equal. */
type Shape = {
  columns: Record<string, { type: string; notNull: boolean; default: string | null; autoincrement: boolean }>
  primaryKey: string[]
  indexes: Record<string, { columns: string[]; unique: boolean; partial: boolean }>
  uniqueColumnSets: string[]
  foreignKeys: string[]
  checks: string[]
}

function normalizeDefault(value: unknown): string | null {
  if (value === undefined || value === null) return null
  let text = typeof value === "boolean" ? (value ? "1" : "0") : String(value)
  text = text.trim()
  while (text.startsWith("(") && text.endsWith(")")) text = text.slice(1, -1).trim()
  text = text.replace(/\s+/g, "").toLowerCase()
  // SQLite stores `DEFAULT true` / `DEFAULT false` as written; they are 1 / 0.
  return text === "true" ? "1" : text === "false" ? "0" : text
}

/**
 * A CHECK expression with quoting, the table prefix and whitespace removed, so
 * the migration's `CHECK (\`id\` = 1)` equals the schema's `"t"."id" = 1`.
 * The migrations write most checks inline (unnamed), so names cannot be compared.
 */
function normalizeCheck(expression: string, table: string): string {
  return expression
    .replace(/[`"]/g, "")
    .replace(new RegExp(`\\b${table}\\.`, "g"), "")
    .replace(/\s+/g, "")
    .toLowerCase()
}

/** Every `CHECK (...)` expression of a CREATE TABLE statement (balanced parentheses). */
function checkExpressions(createSql: string): string[] {
  const found: string[] = []
  const pattern = /\bCHECK\s*\(/gi
  let match: RegExpExecArray | null
  while ((match = pattern.exec(createSql))) {
    let depth = 1
    let index = match.index + match[0].length
    const start = index
    while (index < createSql.length && depth > 0) {
      const char = createSql[index]
      if (char === "(") depth += 1
      else if (char === ")") depth -= 1
      index += 1
    }
    found.push(createSql.slice(start, index - 1))
    pattern.lastIndex = index
  }
  return found
}

const foreignKeyText = (from: string[], tableTo: string, to: string[], onDelete: string, onUpdate: string) =>
  `${from.join(",")}->${tableTo.toLowerCase()}(${to.map((c) => c.toLowerCase()).join(",")}) delete=${onDelete.toLowerCase()} update=${onUpdate.toLowerCase()}`

function shapeFromSnapshot(table: SnapshotTable): Shape {
  const columns: Shape["columns"] = {}
  const primaryKey: string[] = []
  for (const column of Object.values(table.columns)) {
    columns[column.name] = {
      type: column.type.toLowerCase(),
      notNull: column.notNull || column.primaryKey,
      default: normalizeDefault(column.default),
      autoincrement: Boolean(column.autoincrement),
    }
    if (column.primaryKey) primaryKey.push(column.name)
  }
  for (const pk of Object.values(table.compositePrimaryKeys)) primaryKey.push(...pk.columns)
  const indexes: Shape["indexes"] = {}
  for (const index of Object.values(table.indexes)) {
    indexes[index.name] = { columns: index.columns, unique: index.isUnique, partial: Boolean(index.where) }
  }
  const uniqueColumnSets = Object.values(table.uniqueConstraints).map((u) => u.columns.join(","))
  const foreignKeys = Object.values(table.foreignKeys).map((fk) =>
    foreignKeyText(fk.columnsFrom, fk.tableTo, fk.columnsTo, fk.onDelete ?? "no action", fk.onUpdate ?? "no action"),
  )
  const checks = Object.values(table.checkConstraints ?? {}).map((c) => normalizeCheck(c.value, table.name))
  return finish({ columns, primaryKey, indexes, uniqueColumnSets, foreignKeys, checks })
}

function shapeFromDatabase(sqlite: Database.Database, table: string, snapshot: SnapshotTable | undefined): Shape {
  const info = sqlite.prepare(`PRAGMA table_info(${quote(table)})`).all() as Array<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>
  const createSql = (sqlite.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string }).sql
  const columns: Shape["columns"] = {}
  const primaryKey: string[] = []
  for (const column of info) {
    columns[column.name] = {
      type: column.type.toLowerCase(),
      notNull: column.notnull === 1 || column.pk > 0,
      default: normalizeDefault(column.dflt_value),
      autoincrement: /AUTOINCREMENT/i.test(createSql) && column.pk > 0,
    }
    if (column.pk > 0) primaryKey.push(column.name)
  }
  const indexes: Shape["indexes"] = {}
  const uniqueColumnSets: string[] = []
  const indexList = sqlite.prepare(`PRAGMA index_list(${quote(table)})`).all() as Array<{ name: string; unique: number; origin: string }>
  for (const index of indexList) {
    const indexColumns = (sqlite.prepare(`PRAGMA index_info(${quote(index.name)})`).all() as Array<{ name: string | null }>).map((c) => c.name ?? "<expr>")
    if (index.origin === "c") {
      const indexSql = (sqlite.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?").get(index.name) as { sql: string | null } | undefined)?.sql ?? ""
      indexes[index.name] = { columns: indexColumns, unique: index.unique === 1, partial: /\bWHERE\b/i.test(indexSql) }
    } else if (index.origin === "u") {
      uniqueColumnSets.push(indexColumns.join(","))
    }
  }
  // Drizzle expresses a column-level UNIQUE as a named unique index; the live
  // tables created by hand-written DDL carry it as an autoindex. Either side
  // is one unique constraint on that column set.
  if (snapshot) {
    for (const index of Object.values(snapshot.indexes)) {
      if (index.isUnique && !indexes[index.name] && uniqueColumnSets.includes(index.columns.join(","))) {
        uniqueColumnSets.splice(uniqueColumnSets.indexOf(index.columns.join(",")), 1)
        indexes[index.name] = { columns: index.columns, unique: true, partial: false }
      }
    }
  }
  const fkRows = sqlite.prepare(`PRAGMA foreign_key_list(${quote(table)})`).all() as Array<{ id: number; seq: number; table: string; from: string; to: string | null; on_update: string; on_delete: string }>
  const byId = new Map<number, typeof fkRows>()
  for (const row of fkRows) byId.set(row.id, [...(byId.get(row.id) ?? []), row])
  const foreignKeys: string[] = []
  for (const rows of byId.values()) {
    rows.sort((a, b) => a.seq - b.seq)
    const target = rows[0]!.table
    const to = rows.map((row) => row.to ?? primaryKeyOf(sqlite, target)[row.seq] ?? "?")
    foreignKeys.push(foreignKeyText(rows.map((row) => row.from), target, to, rows[0]!.on_delete, rows[0]!.on_update))
  }
  const checks = checkExpressions(createSql).map((expression) => normalizeCheck(expression, table))
  return finish({ columns, primaryKey, indexes, uniqueColumnSets, foreignKeys, checks })
}

function primaryKeyOf(sqlite: Database.Database, table: string): string[] {
  return (sqlite.prepare(`PRAGMA table_info(${quote(table)})`).all() as Array<{ name: string; pk: number }>)
    .filter((c) => c.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((c) => c.name)
}

function finish(shape: Shape): Shape {
  shape.primaryKey.sort()
  shape.uniqueColumnSets.sort()
  shape.foreignKeys.sort()
  shape.checks.sort()
  return shape
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`

/** `path → { migrated, schema }` for every leaf (or array) that differs; empty when equal. */
function leafDifferences(migrated: unknown, fromSchema: unknown, path = ""): Record<string, { migrated: unknown; schema: unknown }> {
  const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
  if (isRecord(migrated) && isRecord(fromSchema)) {
    const out: Record<string, { migrated: unknown; schema: unknown }> = {}
    for (const key of new Set([...Object.keys(migrated), ...Object.keys(fromSchema)])) {
      Object.assign(out, leafDifferences(migrated[key], fromSchema[key], path ? `${path}.${key}` : key))
    }
    return out
  }
  return JSON.stringify(migrated) === JSON.stringify(fromSchema) ? {} : { [path]: { migrated, schema: fromSchema } }
}

function latestSnapshot(): { file: string; snapshot: Snapshot } {
  const files = readdirSync(join(migrationsRoot, "meta"))
    .filter((name) => name.endsWith("_snapshot.json") && !name.startsWith("._"))
    .sort()
  const file = files[files.length - 1]!
  return { file, snapshot: JSON.parse(readFileSync(join(migrationsRoot, "meta", file), "utf8")) as Snapshot }
}

let sqlite: Database.Database
let expected: Snapshot
let cleanup: LegacyTableDropReport

beforeAll(async () => {
  sqlite = new Database(":memory:")
  sqlite.pragma("foreign_keys = ON")
  migrateDatabase(sqlite, migrationsRoot)
  // The startup step that follows the migrations (initDatabase): dead tables go once empty.
  cleanup = dropEmptyLegacyTables(sqlite)
  expected = (await generateSQLiteDrizzleJson(schema)) as unknown as Snapshot
})
afterAll(() => sqlite.close())

describe("the Drizzle schema describes the migrated database", () => {
  it("drops every empty legacy table but the one live tables still reference", () => {
    expect(cleanup.kept.map((kept) => kept.table)).toEqual(["workspace_objects"])
    expect(cleanup.absent).toEqual(["control_dismissed_plans"])
    expect(cleanup.dropped.length + cleanup.kept.length + cleanup.absent.length).toBe(LEGACY_TABLES_PENDING_DROP.length)
    for (const table of cleanup.dropped) expect(expected.tables, `${table} must leave the schema with its drop`).not.toHaveProperty(table)
  })

  it("names exactly the tables the migrations create", () => {
    const databaseTables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>)
      .map((row) => row.name)
      .filter((name) => !isOutsideSchema(name))
    const schemaTables = Object.keys(expected.tables).sort()
    expect(databaseTables).toEqual(schemaTables)
  })

  it("matches every table column for column, with keys, indexes, foreign keys and checks", () => {
    const differences: Record<string, Record<string, { migrated: unknown; schema: unknown }>> = {}
    for (const table of Object.values(expected.tables)) {
      const fromSchema = shapeFromSnapshot(table)
      const fromDatabase = shapeFromDatabase(sqlite, table.name, table)
      const diff = leafDifferences(fromDatabase, fromSchema)
      if (Object.keys(diff).length) differences[table.name] = diff
    }
    if (process.env.SCHEMA_DIFF_OUT) writeFileSync(process.env.SCHEMA_DIFF_OUT, JSON.stringify(differences, null, 1))
    expect(differences).toEqual({})
  })

  it("has the latest snapshot in drizzle/meta, so `drizzle-kit generate` emits no SQL", async () => {
    const { file, snapshot } = latestSnapshot()
    const journal = JSON.parse(readFileSync(join(migrationsRoot, "meta", "_journal.json"), "utf8")) as { entries: Array<{ idx: number; tag: string }> }
    const last = journal.entries[journal.entries.length - 1]!
    expect(file, "the latest migration must have its snapshot").toBe(`${String(last.idx).padStart(4, "0")}_snapshot.json`)
    const current = await generateSQLiteDrizzleJson(schema, snapshot.id)
    await expect(generateSQLiteMigration(snapshot as never, current as never)).resolves.toEqual([])
  })
})
