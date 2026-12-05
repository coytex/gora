import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../contexts/WindowContext", () => ({ getWindowId: () => "main" }))

import { applyRuntimeTargetStatus, resetRuntimeTargetForTests, type RuntimeTargetStatus } from "../runtime-target"
import {
  atomWithWindowStorage,
  readWindowProfileItem,
  removeWindowProfileItem,
  windowProfileStorageKey,
  writeWindowProfileItem,
} from "../window-storage"
import {
  atomWithProfileStorage,
  migrateLegacyLocalKey,
  profileStorage,
  profileStorageKey,
  readProfileItem,
  removeProfileItem,
  writeProfileItem,
} from "../profile-storage"
import { createStore } from "jotai"

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>()
  get length() {
    return this.map.size
  }
  clear() {
    this.map.clear()
  }
  getItem(key: string) {
    return this.map.get(key) ?? null
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
  setItem(key: string, value: string) {
    this.map.set(key, value)
  }
  keys() {
    return [...this.map.keys()].sort()
  }
}

const local: RuntimeTargetStatus = {
  kind: "local",
  serverId: null,
  profileId: null,
  deviceId: null,
  baseUrl: null,
  sshHost: null,
  protocolVersion: 1,
  status: "local",
  lastError: null,
  tunnel: null,
  restartRequired: false,
  configured: { kind: "local" },
}
const server: RuntimeTargetStatus = {
  ...local,
  kind: "server",
  serverId: "srv",
  profileId: "prof",
  deviceId: "dev",
  status: "connected",
  configured: { kind: "server", serverId: "srv", profileId: "prof", deviceId: "dev", baseUrl: "http://127.0.0.1:1", protocolVersion: 1 },
}

let storage: MemoryStorage
beforeEach(() => {
  storage = new MemoryStorage()
  vi.stubGlobal("localStorage", storage)
  resetRuntimeTargetForTests()
})
afterEach(() => {
  vi.unstubAllGlobals()
  resetRuntimeTargetForTests()
})

describe("window-scoped keys are namespaced by profile", () => {
  it("uses `${windowId}:${profileKey}:${key}`", () => {
    applyRuntimeTargetStatus(local)
    expect(windowProfileStorageKey("agents:selectedChatId")).toBe("main:local:agents:selectedChatId")
    applyRuntimeTargetStatus(server)
    expect(windowProfileStorageKey("agents:selectedChatId")).toBe("main:srv/prof:agents:selectedChatId")
  })

  it("migrates the legacy window key exactly once for the local profile", () => {
    applyRuntimeTargetStatus(local)
    storage.setItem("main:agents:selectedChatId", JSON.stringify("chat-42"))

    expect(readWindowProfileItem("agents:selectedChatId")).toBe(JSON.stringify("chat-42"))
    // moved, not copied
    expect(storage.getItem("main:local:agents:selectedChatId")).toBe(JSON.stringify("chat-42"))
    expect(storage.getItem("main:agents:selectedChatId")).toBeNull()

    // a stale legacy value written later is never read again
    storage.setItem("main:agents:selectedChatId", JSON.stringify("stale"))
    expect(readWindowProfileItem("agents:selectedChatId")).toBe(JSON.stringify("chat-42"))
    writeWindowProfileItem("agents:selectedChatId", JSON.stringify("chat-43"))
    expect(storage.getItem("main:agents:selectedChatId")).toBeNull()
    expect(readWindowProfileItem("agents:selectedChatId")).toBe(JSON.stringify("chat-43"))
  })

  it("still honours the older numeric-window and un-prefixed keys for the local profile", () => {
    applyRuntimeTargetStatus(local)
    storage.setItem("1:agents:selectedProject", JSON.stringify({ id: "p" }))
    expect(readWindowProfileItem("agents:selectedProject")).toBe(JSON.stringify({ id: "p" }))
    expect(storage.getItem("main:local:agents:selectedProject")).toBe(JSON.stringify({ id: "p" }))

    storage.setItem("agents-sidebar-open", "false")
    expect(readWindowProfileItem("agents-sidebar-open")).toBe("false")
    expect(storage.getItem("main:local:agents-sidebar-open")).toBe("false")
  })

  it("never reads legacy keys for a server profile", () => {
    applyRuntimeTargetStatus(server)
    storage.setItem("main:agents:selectedChatId", JSON.stringify("local-chat"))
    storage.setItem("agents:selectedChatId", JSON.stringify("older-local-chat"))
    expect(readWindowProfileItem("agents:selectedChatId")).toBeNull()
    expect(storage.getItem("main:agents:selectedChatId")).toBe(JSON.stringify("local-chat"))

    writeWindowProfileItem("agents:selectedChatId", JSON.stringify("server-chat"))
    expect(storage.getItem("main:srv/prof:agents:selectedChatId")).toBe(JSON.stringify("server-chat"))
    // the local profile's value is untouched
    expect(storage.getItem("main:agents:selectedChatId")).toBe(JSON.stringify("local-chat"))
    removeWindowProfileItem("agents:selectedChatId")
    expect(storage.getItem("main:srv/prof:agents:selectedChatId")).toBeNull()
    expect(storage.getItem("main:agents:selectedChatId")).toBe(JSON.stringify("local-chat"))
  })

  it("keeps the local user's selected chat through atomWithWindowStorage", () => {
    // Distinct key: the migration check is cached per key for the session (as in production).
    applyRuntimeTargetStatus(local)
    storage.setItem("main:agents:selectedChatId-atom", JSON.stringify("chat-42"))
    const selected = atomWithWindowStorage<string | null>("agents:selectedChatId-atom", null, { getOnInit: true })
    const store = createStore()
    expect(store.get(selected)).toBe("chat-42")
    store.set(selected, "chat-7")
    expect(storage.getItem("main:local:agents:selectedChatId-atom")).toBe(JSON.stringify("chat-7"))
    expect(storage.keys().filter((k) => k.endsWith("agents:selectedChatId-atom"))).toEqual(["main:local:agents:selectedChatId-atom"])
  })
})

describe("profile storage (app-wide keys)", () => {
  it("prefixes keys with the profile key and migrates the un-prefixed key once (local)", () => {
    applyRuntimeTargetStatus(local)
    expect(profileStorageKey("diary:tabs")).toBe("local:diary:tabs")
    storage.setItem("diary:tabs", JSON.stringify(["a", "b"]))

    expect(readProfileItem("diary:tabs")).toBe(JSON.stringify(["a", "b"]))
    expect(storage.getItem("local:diary:tabs")).toBe(JSON.stringify(["a", "b"]))
    expect(storage.getItem("diary:tabs")).toBeNull()

    writeProfileItem("diary:tabs", JSON.stringify(["c"]))
    expect(profileStorage.getItem("diary:tabs")).toBe(JSON.stringify(["c"]))
    removeProfileItem("diary:tabs")
    expect(storage.keys()).toEqual([])
  })

  it("isolates a server profile from the local profile's values", () => {
    applyRuntimeTargetStatus(server)
    storage.setItem("diary:tabs", JSON.stringify(["local-page"]))
    expect(readProfileItem("diary:tabs")).toBeNull()
    profileStorage.setItem("diary:tabs", JSON.stringify(["server-page"]))
    expect(storage.getItem("srv/prof:diary:tabs")).toBe(JSON.stringify(["server-page"]))
    expect(storage.getItem("diary:tabs")).toBe(JSON.stringify(["local-page"]))
    expect(migrateLegacyLocalKey(storage, "srv/prof:x", ["x"])).toBeNull()
  })

  it("atomWithProfileStorage keeps provider overrides of the local profile and scopes new writes", () => {
    applyRuntimeTargetStatus(local)
    storage.setItem("agents:subChatProviderOverrides", JSON.stringify({ sub1: "codex" }))
    const overrides = atomWithProfileStorage<Record<string, string>>("agents:subChatProviderOverrides", {}, { getOnInit: true })
    const store = createStore()
    expect(store.get(overrides)).toEqual({ sub1: "codex" })
    store.set(overrides, { sub1: "codex", sub2: "claude-code" })
    expect(JSON.parse(storage.getItem("local:agents:subChatProviderOverrides")!)).toEqual({ sub1: "codex", sub2: "claude-code" })
    expect(storage.getItem("agents:subChatProviderOverrides")).toBeNull()
  })
})
