// Test helper: a drizzle better-sqlite3 database backed by node:sqlite, because the
// installed better-sqlite3 binary is built for Electron's Node ABI and cannot load
// under plain Node/vitest.
// @ts-ignore node:sqlite types are not in the installed @types/node
import { DatabaseSync } from "node:sqlite"
import { drizzle } from "drizzle-orm/better-sqlite3"
import * as schema from "../../db/schema"

function shimClient(sqlite: any) {
  return {
    prepare(sql: string) {
      const stmt = sqlite.prepare(sql)
      let raw = false
      const api: any = {
        reader: /^\s*(select|with|pragma)\b/i.test(sql) || /\breturning\b/i.test(sql),
        raw() { raw = true; stmt.setReturnArrays(true); return api },
        run: (...p: unknown[]) => {
          const r = stmt.run(...(p as any[]))
          return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid }
        },
        all: (...p: unknown[]) => stmt.all(...(p as any[])),
        get: (...p: unknown[]) => stmt.get(...(p as any[])),
      }
      void raw
      return api
    },
    transaction(fn: (...a: any[]) => any) {
      const t: any = (...args: any[]) => {
        sqlite.exec("BEGIN")
        try {
          const r = fn(...args)
          sqlite.exec("COMMIT")
          return r
        } catch (e) {
          sqlite.exec("ROLLBACK")
          throw e
        }
      }
      t.default = t; t.deferred = t; t.immediate = t; t.exclusive = t
      return t
    },
  }
}

export function createNodeSqliteDb(ddl: string) {
  const sqlite = new (DatabaseSync as any)(":memory:")
  sqlite.exec("PRAGMA foreign_keys = ON;")
  sqlite.exec(ddl)
  const database = drizzle(shimClient(sqlite) as any, { schema })
  return { sqlite, database }
}
