import Database from "better-sqlite3"
import { mkdtempSync, readFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { MODULES, MODULE_IDS } from "../../../../shared/modules"
import { removeModuleData } from "../remove"
import { DAY_ANALYTICS_KEY_PREFIX } from "../../life/day-analytics"

const db = () => {
  const sqlite = new Database(":memory:")
  migrateDatabase(sqlite, REPO_MIGRATIONS_DIR)
  return sqlite
}
const count = (sqlite: Database.Database, table: string) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n
const read = (path: string | null) => JSON.parse(readFileSync(path!, "utf8"))
const options = () => ({ dataDir: mkdtempSync(join(tmpdir(), "gora-mod-")), version: "9.9.9", now: new Date(2026, 10, 26, 7, 8, 9) })

describe("removeModuleData", () => {
  it("every table a module lists exists in the schema", () => {
    const sqlite = db()
    const present = new Set((sqlite.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as Array<{ name: string }>).map((r) => r.name))
    for (const id of MODULE_IDS) for (const table of MODULES[id].tables) expect(present.has(table), `${id}.${table}`).toBe(true)
  })

  it("finance: exports accounts, liabilities and their reminders, deletes them, leaves other reminders and modules", async () => {
    const sqlite = db()
    sqlite.exec(`
      INSERT INTO finance_accounts (id, name, currency, balance) VALUES ('a1', 'Сбер', 'RUB', 1000);
      INSERT INTO finance_liabilities (id, kind, name, opening_date, created_at, updated_at) VALUES ('l1', 'loan', 'Кредит', '2026-01-01', 1, 1);
      INSERT INTO reminders (id, title, due_at, liability_id, source, created_at, updated_at) VALUES ('r1', 'Платёж по кредиту', 1000, 'l1', 'finance', 1, 1);
      INSERT INTO reminders (id, title, due_at, source, created_at, updated_at) VALUES ('r2', 'Позвонить маме', 2000, 'user', 1, 1);
      INSERT INTO people (id, name) VALUES ('p1', 'Борис');
    `)
    const opts = options()
    const result = await removeModuleData("finance", sqlite, opts)
    expect(result.exportPath).toBe(join(opts.dataDir, "module-exports", "finance-20261126-070809.json"))
    expect(statSync(result.exportPath!).mode & 0o777).toBe(0o600)
    const file = read(result.exportPath)
    expect(file).toMatchObject({ module: "finance", gora: "9.9.9" })
    expect(typeof file.exportedAt).toBe("string")
    expect(file.tables.finance_accounts).toHaveLength(1)
    expect(file.tables.finance_accounts[0]).toMatchObject({ id: "a1", name: "Сбер", balance: 1000 })
    expect(file.tables.finance_liabilities).toHaveLength(1)
    expect(file.tables.reminders.map((r: { id: string }) => r.id)).toEqual(["r1"])
    expect(result.deletedRows).toBe(3)
    expect(count(sqlite, "finance_accounts")).toBe(0)
    expect(count(sqlite, "finance_liabilities")).toBe(0)
    expect(sqlite.prepare(`SELECT id FROM reminders`).all()).toEqual([{ id: "r2" }])
    expect(count(sqlite, "people")).toBe(1)
  })

  it("people: exports and deletes the dossiers and their children in one go, other modules stay", async () => {
    const sqlite = db()
    sqlite.exec(`
      INSERT INTO people (id, name) VALUES ('p1', 'Борис'), ('p2', 'Анна');
      INSERT INTO person_interactions (id, person_id, summary, happened_at) VALUES ('i1', 'p1', 'созвонились', 100);
      INSERT INTO finance_accounts (id, name) VALUES ('a1', 'Касса');
    `)
    const result = await removeModuleData("people", sqlite, options())
    const file = read(result.exportPath)
    expect(file.tables.people.map((p: { name: string }) => p.name).sort()).toEqual(["Анна", "Борис"])
    expect(file.tables.person_interactions).toHaveLength(1)
    expect(result.deletedRows).toBe(3)
    expect(count(sqlite, "people")).toBe(0)
    expect(count(sqlite, "person_interactions")).toBe(0)
    expect(count(sqlite, "finance_accounts")).toBe(1)
  })

  it("analytics: has no tables, clears its kv cache and exports the cleared keys", async () => {
    const sqlite = db()
    const insert = sqlite.prepare("INSERT INTO hub_runtime (key, value) VALUES (?, ?)")
    insert.run(`${DAY_ANALYTICS_KEY_PREFIX}2026-11-25`, '{"summary":"x"}')
    insert.run(`${DAY_ANALYTICS_KEY_PREFIX}2026-11-24`, '{"summary":"y"}')
    insert.run("active_mode", "main")
    const result = await removeModuleData("analytics", sqlite, options())
    expect(read(result.exportPath).tables.analytics_cache.map((r: { key: string }) => r.key).sort()).toEqual([`${DAY_ANALYTICS_KEY_PREFIX}2026-11-24`, `${DAY_ANALYTICS_KEY_PREFIX}2026-11-25`])
    expect(result.deletedRows).toBe(2)
    expect(sqlite.prepare("SELECT key FROM hub_runtime WHERE key = 'active_mode'").all()).toHaveLength(1)
  })

  it("refuses modules that cannot be removed", async () => {
    for (const id of ["today", "memory", "files"] as const) await expect(removeModuleData(id, db(), options())).rejects.toThrow(/only be turned off/)
  })

  it("skips a table the schema does not have and reports it", async () => {
    const sqlite = db()
    sqlite.exec("DROP TABLE board_sync_conflicts")
    const result = await removeModuleData("boards", sqlite, options())
    expect(result.skippedTables).toEqual(["board_sync_conflicts"])
    expect(Object.keys(read(result.exportPath).tables)).not.toContain("board_sync_conflicts")
  })
})
