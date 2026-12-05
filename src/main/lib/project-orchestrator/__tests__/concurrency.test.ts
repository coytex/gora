import { describe, expect, it } from "vitest"
import {
  engineSlotCap,
  engineSlotKey,
  getProjectTaskLimit,
  getProviderTaskCaps,
  getSlotTaskCap,
  setProviderTaskCap,
  loadEngineHeadroom,
  PROJECT_TASK_LIMIT_DEFAULT,
  registerHeadroomSource,
  setProjectTaskLimit,
  slotKind,
  whenHeadroomSourceReady,
  withinTimeout,
  type KvLike,
} from "../concurrency"

/** A key/value handle shaped like the `hub_runtime` table access the kv module uses. */
function fakeSqlite(): KvLike & { rows: Map<string, string> } {
  const rows = new Map<string, string>()
  return {
    rows,
    prepare(sql: string) {
      return {
        get: (key: string) => (rows.has(key) ? { value: rows.get(key) } : undefined),
        all: () => [],
        run: (...params: unknown[]) => {
          if (/INSERT|REPLACE/i.test(sql)) rows.set(String(params[0]), String(params[1]))
          return {}
        },
      }
    },
  }
}

describe("the project task limit setting", () => {
  it("defaults to 8 and accepts 1 to 50", () => {
    const sqlite = fakeSqlite()
    expect(PROJECT_TASK_LIMIT_DEFAULT).toBe(8)
    expect(getProjectTaskLimit(sqlite)).toBe(8)
    expect(setProjectTaskLimit(12, sqlite)).toBe(12)
    expect(getProjectTaskLimit(sqlite)).toBe(12)
    expect(setProjectTaskLimit(1, sqlite)).toBe(1)
    expect(setProjectTaskLimit(50, sqlite)).toBe(50)
  })

  it("refuses values outside the range and ignores a stored value that is not valid", () => {
    const sqlite = fakeSqlite()
    for (const bad of [0, 51, 2.5, -1, Number.NaN]) expect(() => setProjectTaskLimit(bad, sqlite)).toThrow(/whole number from 1 to 50/)
    sqlite.rows.set("project_task_concurrency", "999")
    expect(getProjectTaskLimit(sqlite)).toBe(8)
    sqlite.rows.set("project_task_concurrency", "abc")
    expect(getProjectTaskLimit(sqlite)).toBe(8)
  })
})

describe("engine slots", () => {
  it("tells local models, subscription engines and the rest apart", () => {
    expect(slotKind("acp:local-qwen38")).toBe("local")
    expect(slotKind("claude-code")).toBe("subscription")
    expect(slotKind("codex")).toBe("subscription")
    expect(slotKind("kimi")).toBe("subscription")
    expect(slotKind("cursor")).toBe("other")
    expect(slotKind("acp:my-agent")).toBe("other")
  })

  it("a local llama.cpp connection takes one task at a time whatever the project limit", () => {
    expect(engineSlotCap("acp:local-qwen38", 50, null)).toMatchObject({ kind: "local", cap: 1 })
    expect(engineSlotCap("acp:local-qwen38", 8, { limited: false, usedPercent: 10 }).cap).toBe(1)
  })

  it("other engines follow the project limit", () => {
    expect(engineSlotCap("cursor", 8, null).cap).toBe(8)
    expect(engineSlotCap("acp:my-agent", 3, null).cap).toBe(3)
  })

  it("a subscription engine follows the project limit while it has room", () => {
    expect(engineSlotCap("claude-code", 8, null).cap).toBe(8)
    expect(engineSlotCap("claude-code", 8, { limited: false, usedPercent: 40 }).cap).toBe(8)
    expect(engineSlotCap("claude-code", 8, { limited: false, usedPercent: null }).cap).toBe(8)
  })

  it("a provider that hit its limit gets no slots; one that only reads as used up gets one", () => {
    expect(engineSlotCap("codex", 8, { limited: true, usedPercent: 100 })).toMatchObject({ cap: 0, note: "usage limit reached" })
    expect(engineSlotCap("codex", 8, { limited: true, advisory: true, usedPercent: 100 }).cap).toBe(1)
  })

  it("a subscription engine near its limit gets fewer slots, never fewer than one while it takes work", () => {
    expect(engineSlotCap("claude-code", 8, { limited: false, usedPercent: 72 }).cap).toBe(4)
    expect(engineSlotCap("claude-code", 8, { limited: false, usedPercent: 88 }).cap).toBe(2)
    expect(engineSlotCap("claude-code", 8, { limited: false, usedPercent: 96 }).cap).toBe(1)
    expect(engineSlotCap("claude-code", 1, { limited: false, usedPercent: 88 }).cap).toBe(1)
    expect(engineSlotCap("claude-code", 50, { limited: false, usedPercent: 88 }).cap).toBe(13)
    expect(engineSlotCap("claude-code", 8, { limited: false, usedPercent: 88 }).note).toBe("usage window 88% used")
  })
})

describe("headroom source", () => {
  it("is empty until the usage-limits runtime registers, and only asks about subscription engines", async () => {
    registerHeadroomSource(null)
    expect((await loadEngineHeadroom(["claude-code"])).size).toBe(0)
    const asked: string[][] = []
    registerHeadroomSource(async (providers) => { asked.push([...providers]); return new Map([["claude-code", { limited: false, usedPercent: 50 }]]) })
    expect((await loadEngineHeadroom(["claude-code", "cursor", "acp:local-x", "claude-code"])).get("claude-code")).toMatchObject({ usedPercent: 50 })
    expect(asked).toEqual([["claude-code"]])
    expect((await loadEngineHeadroom(["cursor"])).size).toBe(0)
    registerHeadroomSource(async () => { throw new Error("limits down") })
    expect((await loadEngineHeadroom(["codex"])).size).toBe(0)
    registerHeadroomSource(null)
  })
})

describe("engine slot keys", () => {
  const urls: Record<string, string> = {
    "acp:local-a": "http://llm-a:8080/v1",
    "acp:local-a-alias": "http://LLM-A:8080",
    "acp:local-b": "http://llm-b:8080/v1",
    "acp:local-c": "http://127.0.0.1:9000/v1",
    "acp:local-d": "http://localhost:9000",
  }
  const resolve = (provider: string) => urls[provider] ?? null
  it("two connections or aliases on one server share a key, different servers do not", () => {
    expect(engineSlotKey("acp:local-a", resolve)).toBe("local:llm-a:8080")
    expect(engineSlotKey("acp:local-a-alias", resolve)).toBe("local:llm-a:8080")
    expect(engineSlotKey("acp:local-b", resolve)).toBe("local:llm-b:8080")
    expect(engineSlotKey("acp:local-c", resolve)).toBe(engineSlotKey("acp:local-d", resolve))
  })
  it("falls back to the provider id when the endpoint is unknown, and leaves other engines alone", () => {
    expect(engineSlotKey("acp:local-gone", resolve)).toBe("acp:local-gone")
    expect(engineSlotKey("claude-code", resolve)).toBe("claude-code")
  })
})

describe("headroom waits", () => {
  it("withinTimeout and a stalled source never stall a reading", async () => {
    registerHeadroomSource(() => new Promise(() => {}))
    const started = Date.now()
    expect(await withinTimeout(loadEngineHeadroom(["codex"]), 50, new Map())).toEqual(new Map())
    expect(Date.now() - started).toBeLessThan(1000)
    registerHeadroomSource(null)
  })
  it("whenHeadroomSourceReady resolves on registration or after its timeout", async () => {
    registerHeadroomSource(null)
    const waiting = whenHeadroomSourceReady(5_000)
    registerHeadroomSource(async () => new Map())
    await waiting
    registerHeadroomSource(null)
    const started = Date.now()
    await whenHeadroomSourceReady(30)
    expect(Date.now() - started).toBeGreaterThanOrEqual(25)
  })
})

describe("the owner's per-provider task caps", () => {
  it("stores, reads and clears a cap; bad values are refused and absent means the built-in rule", () => {
    const sqlite = fakeSqlite()
    expect(getProviderTaskCaps(sqlite)).toEqual({})
    expect(setProviderTaskCap("claude-code", 3, sqlite)).toEqual({ "claude-code": 3 })
    expect(setProviderTaskCap("kimi", 2, sqlite)).toEqual({ "claude-code": 3, kimi: 2 })
    expect(setProviderTaskCap("kimi", null, sqlite)).toEqual({ "claude-code": 3 })
    for (const bad of [0, 51, 1.5]) expect(() => setProviderTaskCap("kimi", bad, sqlite)).toThrow(/whole number from 1 to 50/)
  })
  it("replaces the usage cut with the owner's number, but never lifts a hard limit", () => {
    expect(engineSlotCap("claude-code", 8, { limited: false, usedPercent: 99 }).cap).toBe(1)
    expect(engineSlotCap("claude-code", 8, { limited: false, usedPercent: 99 }, 4).cap).toBe(4)
    expect(engineSlotCap("claude-code", 8, null, 2).cap).toBe(2)
    expect(engineSlotCap("kimi", 8, { limited: true, usedPercent: 100 }, 4).cap).toBe(0)
    expect(engineSlotCap("kimi", 8, { limited: true, advisory: true, usedPercent: 100 }, 4).cap).toBe(4)
    expect(engineSlotCap("claude-code", 8, null).cap).toBe(8)
  })
  it("marks an owner cap so it counts over all projects, even at or above the project limit", () => {
    expect(engineSlotCap("claude-code", 3, null, 3).ownerCapped).toBe(true)
    expect(engineSlotCap("claude-code", 3, null, 4).ownerCapped).toBe(true)
    expect(engineSlotCap("claude-code", 3, null).ownerCapped).toBeUndefined()
  })
  it("one cap per slot: local agents on one server share the smallest cap among them", () => {
    const sqlite = fakeSqlite()
    const slot = (id: string) => (id.startsWith("acp:local-") ? "srv:8080" : id)
    setProviderTaskCap("acp:local-a", 2, sqlite)
    setProviderTaskCap("acp:local-b", 3, sqlite)
    expect(getSlotTaskCap("acp:local-a", slot, sqlite)).toBe(2)
    expect(getSlotTaskCap("acp:local-b", slot, sqlite)).toBe(2)
    expect(getSlotTaskCap("acp:local-c", slot, sqlite)).toBe(2)
    expect(getSlotTaskCap("kimi", slot, sqlite)).toBeNull()
  })
})
