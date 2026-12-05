/**
 * The profile key/value store over hub_runtime (src/main/lib/db/kv.ts):
 * strings and JSON, upsert semantics, prefix listing with literal `%`/`_`,
 * batch reads, and the explicit-handle form the server and tests use.
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs run src/main/lib/db/__tests__/kv.test.ts
 */
import Database from "better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../migrate"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

let sqlite: Database.Database
vi.mock("../index", async (orig) => ({ ...(await orig<object>()), getSqlite: () => sqlite }))

import { kv } from "../kv"

beforeEach(() => {
  sqlite = new Database(":memory:")
  migrateDatabase(sqlite, REPO_MIGRATIONS_DIR)
})
afterEach(() => sqlite.close())

describe("kv", () => {
  it("gets, sets (upsert), removes; absent and NULL read as null", () => {
    expect(kv.get("a")).toBeNull()
    kv.set("a", "1")
    kv.set("a", "2")
    expect(kv.get("a")).toBe("2")
    kv.set("n", null)
    expect(kv.get("n")).toBeNull()
    expect(sqlite.prepare("SELECT count(*) AS c FROM hub_runtime WHERE key IN ('a', 'n')").get()).toEqual({ c: 2 })
    kv.remove("a")
    kv.remove("missing")
    expect(kv.get("a")).toBeNull()
  })

  it("stores JSON and tolerates malformed stored values", () => {
    kv.setJson("models_config", { default: { provider: "p" }, revision: 3 })
    expect(kv.getJson<{ revision: number }>("models_config")).toEqual({ default: { provider: "p" }, revision: 3 })
    sqlite.prepare("UPDATE hub_runtime SET value = '{not json' WHERE key = ?").run("models_config")
    expect(kv.getJson("models_config")).toBeNull()
    expect(kv.getJson("absent")).toBeNull()
  })

  it("lists by prefix in key order with a limit, matching % and _ literally", () => {
    for (const key of ["day_analytics:2026-10-30", "day_analytics:2026-10-31", "day_analytics:2026-11-01", "day_analyticsX", "other"]) kv.set(key, key)
    expect(kv.listPrefix("day_analytics:").map((e) => e.key)).toEqual([
      "day_analytics:2026-10-30",
      "day_analytics:2026-10-31",
      "day_analytics:2026-11-01",
    ])
    expect(kv.listPrefix("day_analytics:", { order: "desc", limit: 2 }).map((e) => e.key)).toEqual(["day_analytics:2026-11-01", "day_analytics:2026-10-31"])
    kv.set("100%", "x")
    kv.set("1000", "y")
    expect(kv.listPrefix("100%").map((e) => e.key)).toEqual(["100%"])
    expect(kv.listPrefix("day_").map((e) => e.key)).toHaveLength(4)
  })

  it("reads many keys at once, keeping NULL values and skipping absent keys", () => {
    kv.set("chat-attention:resolved:a", "m1")
    kv.set("chat-attention:resolved:b", null)
    const found = kv.getMany(["chat-attention:resolved:a", "chat-attention:resolved:b", "chat-attention:resolved:c"])
    expect([...found.entries()]).toEqual([
      ["chat-attention:resolved:a", "m1"],
      ["chat-attention:resolved:b", null],
    ])
    expect(kv.getMany([]).size).toBe(0)
  })

  it("works against an explicit handle (the server and tests pass their own)", () => {
    const other = new Database(":memory:")
    migrateDatabase(other, REPO_MIGRATIONS_DIR)
    kv.set("runtime:profile_id", "p-1", other)
    expect(kv.get("runtime:profile_id", other)).toBe("p-1")
    expect(kv.get("runtime:profile_id")).toBeNull()
    other.close()
  })
})
