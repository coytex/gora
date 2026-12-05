import type { KvSqlite } from "../../db/kv"

export interface MemoryKv extends KvSqlite {
  data: Map<string, string | null>
}

/**
 * In-memory stand-in for the better-sqlite3 handle `db/kv.ts` talks to. It implements exactly the
 * statement shapes kv.ts uses: select by key, upsert, delete by key, and select-many through json_each.
 */
export function memoryKv(): MemoryKv {
  const data = new Map<string, string | null>()
  return {
    data,
    prepare(sql: string) {
      const q = sql.replace(/\s+/g, " ").trim()
      if (/^SELECT value FROM hub_runtime WHERE key = \?$/i.test(q)) {
        return {
          get: (k: unknown) => (data.has(String(k)) ? { value: data.get(String(k)) ?? null } : undefined),
          all: () => [],
          run: () => undefined,
        }
      }
      if (/^INSERT INTO hub_runtime/i.test(q)) {
        return {
          get: () => undefined,
          all: () => [],
          run: (k: unknown, v: unknown) => void data.set(String(k), v == null ? null : String(v)),
        }
      }
      if (/^DELETE FROM hub_runtime WHERE key = \?$/i.test(q)) {
        return { get: () => undefined, all: () => [], run: (k: unknown) => void data.delete(String(k)) }
      }
      if (/^SELECT key, value FROM hub_runtime WHERE key IN \(SELECT value FROM json_each\(\?\)\)/i.test(q)) {
        return {
          get: () => undefined,
          all: (json: unknown) =>
            (JSON.parse(String(json)) as string[]).filter((k) => data.has(k)).map((key) => ({ key, value: data.get(key) ?? null })),
          run: () => undefined,
        }
      }
      throw new Error(`memoryKv: unsupported statement: ${q}`)
    },
  }
}
