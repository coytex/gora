/**
 * The startup drop of dead tables (src/main/lib/db/legacy-tables.ts) on a
 * database migrated through the real chain: empty, unreferenced tables go;
 * a table with rows stays and is logged; a table a live foreign key or
 * trigger still names stays; a second run is a no-op; a database without the
 * tables is left alone.
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs run src/main/lib/db/__tests__/legacy-tables.test.ts
 */
import Database from "better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../migrate"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { dropEmptyLegacyTables, LEGACY_TABLES_PENDING_DROP } from "../legacy-tables"

let sqlite: Database.Database
const tables = () => (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name)

beforeEach(() => {
  sqlite = new Database(":memory:")
  sqlite.pragma("foreign_keys = ON")
  migrateDatabase(sqlite, REPO_MIGRATIONS_DIR)
})
afterEach(() => sqlite.close())

describe("dropEmptyLegacyTables", () => {
  it("drops the empty, unreferenced legacy tables of a migrated database and keeps the referenced one", () => {
    const before = tables()
    for (const table of LEGACY_TABLES_PENDING_DROP) if (table !== "control_dismissed_plans") expect(before).toContain(table)
    const lines: string[] = []
    const report = dropEmptyLegacyTables(sqlite, { log: (line) => lines.push(line) })

    expect(report.absent).toEqual(["control_dismissed_plans"]) // never created by a migration
    expect(report.kept).toEqual([
      {
        table: "workspace_objects",
        reason: expect.stringMatching(/referenced by .*trigger sub_chats_workspace_intelligence_guard_update.*workspace_activity\.object_id.*workspace_suggestions\.target_object_id/),
      },
    ])
    expect(report.dropped.sort()).toEqual(
      LEGACY_TABLES_PENDING_DROP.filter((table) => table !== "workspace_objects" && table !== "control_dismissed_plans").sort(),
    )
    const after = tables()
    for (const table of report.dropped) expect(after).not.toContain(table)
    expect(after).toContain("workspace_objects")
    expect(after).toContain("notes") // never a candidate
    expect(lines[0]).toMatch(/^\[DB\] dropped 16 empty legacy table\(s\): /)
    expect(lines[1]).toMatch(/^\[DB\] kept legacy table workspace_objects: referenced by /)
    // Live tables that referenced dropped parents are untouched.
    expect(sqlite.prepare("SELECT count(*) AS n FROM chats").get()).toEqual({ n: 0 })
    expect(sqlite.pragma("integrity_check", { simple: true })).toBe("ok")

    // Idempotent: nothing left to drop, the kept table is still kept.
    const again = dropEmptyLegacyTables(sqlite)
    expect(again.dropped).toEqual([])
    expect(again.absent.sort()).toEqual([...report.dropped, "control_dismissed_plans"].sort())
    expect(again.kept.map((k) => k.table)).toEqual(["workspace_objects"])
  })

  it("never drops a table that has rows, and drops it once the rows are gone", () => {
    sqlite.prepare("INSERT INTO claude_code_credentials (id, oauth_token, connected_at, user_id) VALUES ('default', 'ciphertext', 1761900000, NULL)").run()
    const report = dropEmptyLegacyTables(sqlite)
    expect(report.kept).toContainEqual({ table: "claude_code_credentials", reason: "1 row(s)" })
    expect(report.dropped).not.toContain("claude_code_credentials")
    expect(tables()).toContain("claude_code_credentials")

    sqlite.prepare("DELETE FROM claude_code_credentials").run()
    const later = dropEmptyLegacyTables(sqlite)
    expect(later.dropped).toEqual(["claude_code_credentials"])
    expect(tables()).not.toContain("claude_code_credentials")
  })

  it("keeps an empty parent while a child outside the list still references it", () => {
    // Pretend only the parent is listed: the (empty) child table outside the list keeps it.
    const report = dropEmptyLegacyTables(sqlite, { tables: ["workspace_boards"] })
    expect(report.dropped).toEqual([])
    expect(report.kept[0]!.table).toBe("workspace_boards")
    expect(report.kept[0]!.reason).toContain("workspace_board_columns.board_id")
    expect(tables()).toContain("workspace_boards")
  })

  it("leaves a database without the tables alone", () => {
    const bare = new Database(":memory:")
    bare.exec("CREATE TABLE notes (id text primary key)")
    const report = dropEmptyLegacyTables(bare)
    expect(report).toEqual({ dropped: [], kept: [], absent: [...LEGACY_TABLES_PENDING_DROP] })
    expect(bare.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([{ name: "notes" }])
    bare.close()
  })
})
