/**
 * The question wait setting (runs/ask-user-wait.ts): four modes the owner picks in Settings, kept in the
 * profile's key/value store, resolved to one timeout and one outcome for every engine.
 */
import { describe, expect, it } from "vitest"
import { ASK_USER_WAIT_MODES, DEFAULT_ASK_USER_WAIT_MODE } from "../../../../shared/ask-user-wait"
import type { KvSqlite } from "../../db/kv"
import { getAskUserWait, getAskUserWaitMode, setAskUserWaitMode } from "../ask-user-wait"

/** The `hub_runtime` table as a Map (the two statements the key/value store issues for one key). */
function memoryKv(): KvSqlite & { rows: Map<string, string | null> } {
  const rows = new Map<string, string | null>()
  return {
    rows,
    prepare: (sql: string) => ({
      get: (key: unknown) => (rows.has(String(key)) ? { value: rows.get(String(key)) } : undefined),
      all: () => [],
      run: (key: unknown, value: unknown) => {
        if (sql.startsWith("INSERT")) rows.set(String(key), value as string | null)
        return undefined
      },
    }),
  }
}

const HOUR = 60 * 60_000

describe("question wait setting", () => {
  it("defaults to six hours, then stop", () => {
    expect(DEFAULT_ASK_USER_WAIT_MODE).toBe("stop-6h")
    expect(getAskUserWait(memoryKv())).toEqual({ mode: "stop-6h", timeoutMs: 6 * HOUR, onTimeout: "stop" })
  })

  it("offers exactly the four waits the owner decided on", () => {
    const store = memoryKv()
    const waits = ASK_USER_WAIT_MODES.map((mode) => {
      setAskUserWaitMode(mode, store)
      return getAskUserWait(store)
    })
    expect(waits).toEqual([
      { mode: "stop-6h", timeoutMs: 6 * HOUR, onTimeout: "stop" },
      { mode: "stop-24h", timeoutMs: 24 * HOUR, onTimeout: "stop" },
      { mode: "unlimited", timeoutMs: null, onTimeout: "stop" },
      { mode: "continue-6h", timeoutMs: 6 * HOUR, onTimeout: "continue" },
    ])
  })

  it("keeps the choice in the profile store and ignores a value it does not know", () => {
    const store = memoryKv()
    setAskUserWaitMode("continue-6h", store)
    expect(store.rows.get("ask_user_wait")).toBe("continue-6h")
    expect(getAskUserWaitMode(store)).toBe("continue-6h")
    store.rows.set("ask_user_wait", "forever")
    expect(getAskUserWaitMode(store)).toBe("stop-6h")
    expect(() => setAskUserWaitMode("forever" as never, store)).toThrow(/Unknown question wait/)
  })
})
