import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../contexts/WindowContext", () => ({ getWindowId: () => "main" }))

import { applyRuntimeTargetStatus, resetRuntimeTargetForTests, type RuntimeTargetStatus } from "../runtime-target"
import { profileStorage } from "../profile-storage"
import { readWindowProfileItem, writeWindowProfileItem } from "../window-storage"
import { loadGlobalDrafts, saveGlobalDrafts } from "../../features/agents/lib/drafts"
import {
  carryOverTransferredProfile,
  carryoverTargetKey,
  profileCarryoverMarkerKey,
  type CarryoverStorage,
} from "../profile-carryover"

class MemoryStorage implements Storage {
  readonly map = new Map<string, string>()
  failWrites: ((key: string) => boolean) | null = null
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
    if (this.failWrites?.(key)) throw new Error("QuotaExceededError")
    this.map.set(key, value)
  }
  snapshot() {
    return Object.fromEntries([...this.map.entries()].sort(([a], [b]) => a.localeCompare(b)))
  }
}

const SERVER_KEY = "srv/prof"
const TRANSFER_ID = "transfer-1"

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
const transferred: RuntimeTargetStatus = { ...server, transferredFrom: { profileKey: "local", transferId: TRANSFER_ID } }

const DRAFTS = {
  "chat-1:sub-1": { text: "unsent reply", updatedAt: 1 },
  "draft-abc": { text: "new chat draft", updatedAt: 2, isVisible: true },
}

/** Write the owner's state under the local profile through the real writers. */
function seedLocalProfile(storage: MemoryStorage) {
  applyRuntimeTargetStatus(local)
  // profile-storage: `local:${key}` (provider/model overrides, diary tabs, hub selection)
  profileStorage.setItem("agents:subChatProviderOverrides", JSON.stringify({ "sub-1": "codex" }))
  profileStorage.setItem("agents:subChatModelIds", JSON.stringify({ "sub-1": "opus" }))
  profileStorage.setItem("diary:tabs", JSON.stringify(["doc-1", "doc-2"]))
  profileStorage.setItem("diary:active", "doc-2")
  profileStorage.setItem("gora:hub-selection:life", JSON.stringify({ chatId: "chat-1", subChatId: "sub-1" }))
  // window-storage: `main:local:${key}` (selected chat, open tabs, pinned chats)
  writeWindowProfileItem("agents:selectedChatId", JSON.stringify("chat-1"))
  writeWindowProfileItem("agent-open-sub-chats-chat-1", JSON.stringify(["sub-1", "sub-2"]))
  writeWindowProfileItem("agent-pinned-chats-proj-1", JSON.stringify(["chat-1"]))
  // another window of the same profile
  storage.setItem("window-2:local:agents:selectedChatId", JSON.stringify("chat-2"))
  // drafts: `agent-drafts:local`
  saveGlobalDrafts(DRAFTS)
}

const LOCAL_KEYS = [
  "local:agents:subChatProviderOverrides",
  "local:agents:subChatModelIds",
  "local:diary:tabs",
  "local:diary:active",
  "local:gora:hub-selection:life",
  "main:local:agents:selectedChatId",
  "main:local:agent-open-sub-chats-chat-1",
  "main:local:agent-pinned-chats-proj-1",
  "window-2:local:agents:selectedChatId",
  "agent-drafts:local",
]

/** Keys that are not profile-scoped for "local" and must never be copied. */
function seedForeignKeys(storage: MemoryStorage) {
  storage.setItem("theme", "dark")
  storage.setItem("agent-drafts-global", "{}") // pre-namespacing legacy blob
  storage.setItem("main:agents:selectedChatId", '"legacy"') // pre-namespacing window key
  storage.setItem("localish:diary:tabs", "[]")
  storage.setItem("other/prof:diary:tabs", '["other"]') // another server profile
  storage.setItem("agent-drafts:other/prof", "{}")
  storage.setItem("a:b:local:nested", "x") // window id with ":" is not a window id
  storage.setItem("local", "bare")
  storage.setItem("local:", "empty")
}

let storage: MemoryStorage
beforeEach(() => {
  storage = new MemoryStorage()
  vi.stubGlobal("localStorage", storage)
  vi.stubGlobal("window", { dispatchEvent: () => true })
  vi.spyOn(console, "log").mockImplementation(() => {})
  resetRuntimeTargetForTests()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetRuntimeTargetForTests()
})

describe("carryoverTargetKey", () => {
  it("maps the three key families and nothing else", () => {
    expect(carryoverTargetKey("local:diary:tabs", "local", SERVER_KEY)).toBe("srv/prof:diary:tabs")
    expect(carryoverTargetKey("main:local:agent-open-sub-chats-c", "local", SERVER_KEY)).toBe("main:srv/prof:agent-open-sub-chats-c")
    expect(carryoverTargetKey("window-2:local:agents:selectedChatId", "local", SERVER_KEY)).toBe("window-2:srv/prof:agents:selectedChatId")
    expect(carryoverTargetKey("agent-drafts:local", "local", SERVER_KEY)).toBe("agent-drafts:srv/prof")

    for (const key of ["theme", "agent-drafts-global", "main:agents:selectedChatId", "localish:x", "other/prof:diary:tabs", "agent-drafts:other/prof", "a:b:local:nested", "local", "local:", "main:local:", "gora:profile-carryover:srv/prof:t"]) {
      expect(carryoverTargetKey(key, "local", SERVER_KEY), key).toBeNull()
    }
  })
})

describe("carryOverTransferredProfile", () => {
  it("copies each key family exactly once and the real server-profile readers see the state", () => {
    seedLocalProfile(storage)
    seedForeignKeys(storage)
    const before = storage.snapshot()
    expect(LOCAL_KEYS.every((key) => key in before)).toBe(true)

    applyRuntimeTargetStatus(transferred)
    const result = carryOverTransferredProfile(transferred, storage)

    expect(result).toEqual({ ran: true, skippedReason: null, copied: LOCAL_KEYS.length, kept: 0, failed: 0 })
    const after = storage.snapshot()
    const added = Object.keys(after).filter((key) => !(key in before)).sort()
    expect(added).toEqual(
      [
        ...LOCAL_KEYS.map((key) => carryoverTargetKey(key, "local", SERVER_KEY)!),
        profileCarryoverMarkerKey(SERVER_KEY, TRANSFER_ID),
      ].sort(),
    )
    expect(profileCarryoverMarkerKey(SERVER_KEY, TRANSFER_ID)).toBe("gora:profile-carryover:srv/prof:transfer-1")
    // Values are byte-identical copies.
    for (const key of LOCAL_KEYS) expect(after[carryoverTargetKey(key, "local", SERVER_KEY)!]).toBe(before[key])

    // The real readers, now resolving the server profile, find the owner's state.
    expect(profileStorage.getItem("agents:subChatProviderOverrides")).toBe(before["local:agents:subChatProviderOverrides"])
    expect(profileStorage.getItem("diary:tabs")).toBe(JSON.stringify(["doc-1", "doc-2"]))
    expect(profileStorage.getItem("gora:hub-selection:life")).toBe(before["local:gora:hub-selection:life"])
    expect(readWindowProfileItem("agents:selectedChatId")).toBe(JSON.stringify("chat-1"))
    expect(readWindowProfileItem("agent-open-sub-chats-chat-1")).toBe(JSON.stringify(["sub-1", "sub-2"]))
    expect(readWindowProfileItem("agent-pinned-chats-proj-1")).toBe(JSON.stringify(["chat-1"]))
    expect(loadGlobalDrafts()).toEqual(DRAFTS)
    expect(storage.getItem("window-2:srv/prof:agents:selectedChatId")).toBe(JSON.stringify("chat-2"))

    // Foreign / legacy / other-profile keys were neither copied nor altered.
    for (const key of ["theme", "agent-drafts-global", "main:agents:selectedChatId", "localish:diary:tabs", "other/prof:diary:tabs", "agent-drafts:other/prof", "a:b:local:nested", "local", "local:"]) {
      expect(after[key]).toBe(before[key])
    }
    expect(Object.keys(after).filter((key) => key.includes("srv/prof"))).toHaveLength(LOCAL_KEYS.length + 1)
  })

  it("runs once per transfer: the marker stops a second run, even after the server key was removed", () => {
    seedLocalProfile(storage)
    applyRuntimeTargetStatus(transferred)
    expect(carryOverTransferredProfile(transferred, storage).copied).toBe(LOCAL_KEYS.length)

    storage.removeItem("srv/prof:diary:tabs")
    storage.setItem("local:diary:later", "new local key")
    const second = carryOverTransferredProfile(transferred, storage)
    expect(second).toEqual({ ran: false, skippedReason: "already-done", copied: 0, kept: 0, failed: 0 })
    expect(storage.getItem("srv/prof:diary:tabs")).toBeNull()
    expect(storage.getItem("srv/prof:diary:later")).toBeNull()

    // A different transfer to the same profile is a new carry-over, still never overwriting.
    const next: RuntimeTargetStatus = { ...server, transferredFrom: { profileKey: "local", transferId: "transfer-2" } }
    const third = carryOverTransferredProfile(next, storage)
    expect(third).toMatchObject({ ran: true, copied: 2, kept: LOCAL_KEYS.length - 1, failed: 0 })
    expect(storage.getItem("srv/prof:diary:tabs")).toBe(JSON.stringify(["doc-1", "doc-2"]))
    expect(storage.getItem("srv/prof:diary:later")).toBe("new local key")
  })

  it("does not overwrite keys that already exist under the server profile", () => {
    seedLocalProfile(storage)
    storage.setItem("srv/prof:diary:tabs", JSON.stringify(["server-doc"]))
    storage.setItem("main:srv/prof:agents:selectedChatId", JSON.stringify("server-chat"))
    storage.setItem("agent-drafts:srv/prof", JSON.stringify({ "chat-9:sub-9": { text: "server draft", updatedAt: 9 } }))

    const result = carryOverTransferredProfile(transferred, storage)
    expect(result).toMatchObject({ ran: true, copied: LOCAL_KEYS.length - 3, kept: 3, failed: 0 })
    expect(storage.getItem("srv/prof:diary:tabs")).toBe(JSON.stringify(["server-doc"]))
    expect(storage.getItem("main:srv/prof:agents:selectedChatId")).toBe(JSON.stringify("server-chat"))
    expect(JSON.parse(storage.getItem("agent-drafts:srv/prof")!)).toEqual({ "chat-9:sub-9": { text: "server draft", updatedAt: 9 } })
    // The rest of the families still arrived.
    expect(storage.getItem("srv/prof:diary:active")).toBe("doc-2")
    expect(storage.getItem("main:srv/prof:agent-open-sub-chats-chat-1")).toBe(JSON.stringify(["sub-1", "sub-2"]))
  })

  it("does nothing without transferredFrom, for local targets or without usable storage", () => {
    seedLocalProfile(storage)
    const before = storage.snapshot()

    const cases: Array<[RuntimeTargetStatus | null, string]> = [
      [null, "not-server"],
      [local, "not-server"],
      [{ ...local, transferredFrom: { profileKey: "local", transferId: TRANSFER_ID } }, "not-server"],
      [server, "no-transfer"],
      [{ ...server, transferredFrom: null }, "no-transfer"],
      [{ ...server, transferredFrom: { profileKey: "local", transferId: "" } }, "no-transfer"],
      [{ ...server, transferredFrom: { profileKey: "other" as "local", transferId: TRANSFER_ID } }, "unsupported-source"],
      [{ ...transferred, profileId: null }, "not-server"],
    ]
    for (const [status, reason] of cases) {
      expect(carryOverTransferredProfile(status, storage), reason).toMatchObject({ ran: false, skippedReason: reason, copied: 0 })
    }
    expect(storage.snapshot()).toEqual(before)

    expect(carryOverTransferredProfile(transferred, null)).toMatchObject({ ran: false, skippedReason: "no-storage" })
  })

  it("leaves the local keys intact so switching back to local still works", () => {
    seedLocalProfile(storage)
    const localBefore = Object.fromEntries(LOCAL_KEYS.map((key) => [key, storage.getItem(key)]))

    applyRuntimeTargetStatus(transferred)
    carryOverTransferredProfile(transferred, storage)
    for (const key of LOCAL_KEYS) expect(storage.getItem(key), key).toBe(localBefore[key])

    // The server profile keeps working on its own copy without touching the local one.
    profileStorage.setItem("diary:tabs", JSON.stringify(["server-only"]))
    saveGlobalDrafts({ "chat-1:sub-1": { text: "edited on server", updatedAt: 5 } })
    expect(storage.getItem("local:diary:tabs")).toBe(localBefore["local:diary:tabs"])

    applyRuntimeTargetStatus(local)
    expect(profileStorage.getItem("diary:tabs")).toBe(JSON.stringify(["doc-1", "doc-2"]))
    expect(readWindowProfileItem("agent-open-sub-chats-chat-1")).toBe(JSON.stringify(["sub-1", "sub-2"]))
    expect(loadGlobalDrafts()).toEqual(DRAFTS)
  })

  it("does not set the marker when a write fails, and the next launch retries without overwriting", () => {
    seedLocalProfile(storage)
    storage.failWrites = (key) => key === "srv/prof:diary:active"
    vi.spyOn(console, "warn").mockImplementation(() => {})

    const first = carryOverTransferredProfile(transferred, storage)
    expect(first).toMatchObject({ ran: true, copied: LOCAL_KEYS.length - 1, failed: 1 })
    expect(storage.getItem(profileCarryoverMarkerKey(SERVER_KEY, TRANSFER_ID))).toBeNull()

    storage.failWrites = null
    storage.setItem("srv/prof:diary:tabs", JSON.stringify(["edited since"]))
    const second = carryOverTransferredProfile(transferred, storage)
    expect(second).toMatchObject({ ran: true, copied: 1, kept: LOCAL_KEYS.length - 1, failed: 0 })
    expect(storage.getItem("srv/prof:diary:active")).toBe("doc-2")
    expect(storage.getItem("srv/prof:diary:tabs")).toBe(JSON.stringify(["edited since"]))
    expect(storage.getItem(profileCarryoverMarkerKey(SERVER_KEY, TRANSFER_ID))).not.toBeNull()
  })

  it("only needs getItem/setItem/key/length from storage", () => {
    const minimal: CarryoverStorage = storage
    seedLocalProfile(storage)
    expect(carryOverTransferredProfile(transferred, minimal).copied).toBe(LOCAL_KEYS.length)
  })
})
