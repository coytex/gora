import { describe, expect, it } from "vitest"
import type { KvSqlite } from "../../db/kv"
import { PINNED_PROJECTS_KEY, readPinnedProjects, setProjectPinned } from "../pins"

/** A hub_runtime stand-in: the two statements the kv store runs for get and set. */
function memoryKv(): KvSqlite & { rows: Map<string, string | null> } {
  const rows = new Map<string, string | null>()
  return {
    rows,
    prepare: (sql: string) => ({
      get: (key: unknown) => (rows.has(key as string) ? { value: rows.get(key as string) } : undefined),
      all: () => [],
      run: (key: unknown, value: unknown) => { if (sql.startsWith("INSERT")) rows.set(key as string, value as string | null); return undefined },
    }),
  }
}

describe("pinned projects", () => {
  it("is empty until something is pinned, and survives a corrupt value", () => {
    const sqlite = memoryKv()
    expect(readPinnedProjects(sqlite)).toEqual([])
    sqlite.rows.set(PINNED_PROJECTS_KEY, "{not json")
    expect(readPinnedProjects(sqlite)).toEqual([])
    sqlite.rows.set(PINNED_PROJECTS_KEY, JSON.stringify(["a", 3, "a", "", "b"]))
    expect(readPinnedProjects(sqlite)).toEqual(["a", "b"])
  })

  it("keeps the pin order: a new pin goes last, pinning again keeps the place, unpinning removes", () => {
    const sqlite = memoryKv()
    setProjectPinned("a", true, { sqlite })
    setProjectPinned("b", true, { sqlite })
    expect(setProjectPinned("a", true, { sqlite })).toEqual(["a", "b"])
    expect(setProjectPinned("c", true, { sqlite })).toEqual(["a", "b", "c"])
    expect(setProjectPinned("b", false, { sqlite })).toEqual(["a", "c"])
    expect(readPinnedProjects(sqlite)).toEqual(["a", "c"])
  })

  it("drops the pins of projects that are gone when it writes", () => {
    const sqlite = memoryKv()
    sqlite.rows.set(PINNED_PROJECTS_KEY, JSON.stringify(["gone", "a"]))
    expect(setProjectPinned("b", true, { sqlite, existing: new Set(["a", "b"]) })).toEqual(["a", "b"])
  })
})
