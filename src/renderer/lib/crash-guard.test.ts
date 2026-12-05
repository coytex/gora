import { describe, expect, it } from "vitest"
import { CRASH_RECORD_KEY, STARTUP_WINDOW_MS, createCrashGuard, type CrashStorage } from "./crash-guard"

function memory(seed: Record<string, string> = {}): CrashStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(seed))
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
    key: (i) => [...data.keys()][i] ?? null,
    get length() { return data.size },
  }
}
const SEED = {
  "main:local:gora:dock:v2": "{}", "local:gora:dock:v1": "{}", "agents:previewViewports": "{}",
  "1:local:agents:selectedChatId": '"c1"', "local:agents:lastSelectedAgentId": '"kimi"', theme: "dark",
}

describe("crash guard", () => {
  it("does nothing after a single startup crash", () => {
    const store = memory(SEED), guard = createCrashGuard(store)
    expect(guard.recordCrash(500)).toBe(1)
    expect(guard.resetIfLooping()).toBeNull()
    expect(store.data.size).toBe(Object.keys(SEED).length + 1)
  })

  it("drops the restored UI state when startup crashes twice in a row, and nothing else", () => {
    const store = memory(SEED), guard = createCrashGuard(store)
    guard.recordCrash(400); guard.recordCrash(900)
    const removed = guard.resetIfLooping()
    expect(removed?.sort()).toEqual(["1:local:agents:selectedChatId", "agents:previewViewports", "local:gora:dock:v1", "main:local:gora:dock:v2"])
    expect([...store.data.keys()].sort()).toEqual(["local:agents:lastSelectedAgentId", "theme"])
    expect(guard.resetIfLooping()).toBeNull()
  })

  it("a crash after a long session starts the count again from one", () => {
    const store = memory(SEED), guard = createCrashGuard(store)
    guard.recordCrash(100)
    expect(guard.recordCrash(STARTUP_WINDOW_MS + 1)).toBe(1)
    expect(guard.resetIfLooping()).toBeNull()
  })

  it("a healthy page clears the streak, a crashed page does not", () => {
    const healthy = memory(), a = createCrashGuard(healthy)
    a.recordCrash(100); const b = createCrashGuard(healthy); b.markHealthy()
    expect(healthy.data.has(CRASH_RECORD_KEY)).toBe(false)
    const crashed = memory(), c = createCrashGuard(crashed)
    c.recordCrash(100); c.markHealthy()
    expect(crashed.data.has(CRASH_RECORD_KEY)).toBe(true)
  })

  it("survives a damaged record and unavailable storage", () => {
    const damaged = memory({ [CRASH_RECORD_KEY]: "{not json" })
    expect(createCrashGuard(damaged).recordCrash(1)).toBe(1)
    const none = createCrashGuard(null)
    expect(none.recordCrash(1)).toBe(0)
    expect(none.resetIfLooping()).toBeNull()
    const throwing = { ...memory(), getItem() { throw new Error("blocked") }, setItem() { throw new Error("blocked") } } as CrashStorage
    expect(() => createCrashGuard(throwing).recordCrash(1)).not.toThrow()
  })
})
