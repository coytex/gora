import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { applyRuntimeTargetStatus, resetRuntimeTargetForTests, type RuntimeTargetStatus } from "../../../../lib/runtime-target"
import {
  getDraftsStorageKey,
  getNewChatDrafts,
  getSubChatDraft,
  LEGACY_DRAFTS_STORAGE_KEY,
  loadGlobalDrafts,
  saveSubChatDraft,
} from "../drafts"

class MemoryStorage {
  readonly map = new Map<string, string>()
  getItem(key: string) {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.map.set(key, value)
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
}

const local: RuntimeTargetStatus = {
  kind: "local", serverId: null, profileId: null, deviceId: null, baseUrl: null, sshHost: null,
  protocolVersion: 1, status: "local", lastError: null, tunnel: null, restartRequired: false, configured: { kind: "local" },
}
const server: RuntimeTargetStatus = {
  ...local, kind: "server", serverId: "srv", profileId: "prof", deviceId: "dev", status: "offline",
  configured: { kind: "server", serverId: "srv", profileId: "prof", deviceId: "dev", baseUrl: "http://127.0.0.1:1", protocolVersion: 1 },
}

const legacyBlob = {
  "chat1:sub1": { text: "hello from before", updatedAt: 1 },
  "draft-abc": { text: "new chat draft", updatedAt: 2, isVisible: true },
}

let storage: MemoryStorage
beforeEach(() => {
  storage = new MemoryStorage()
  vi.stubGlobal("localStorage", storage)
  vi.stubGlobal("window", { dispatchEvent: () => true })
  resetRuntimeTargetForTests()
})
afterEach(() => {
  vi.unstubAllGlobals()
  resetRuntimeTargetForTests()
})

describe("drafts are stored per profile", () => {
  it("keeps an existing local user's drafts exactly, moving the legacy blob once", () => {
    applyRuntimeTargetStatus(local)
    storage.setItem(LEGACY_DRAFTS_STORAGE_KEY, JSON.stringify(legacyBlob))
    expect(getDraftsStorageKey()).toBe("agent-drafts:local")

    expect(getSubChatDraft("chat1", "sub1")).toBe("hello from before")
    expect(getNewChatDrafts().map((d) => d.text)).toEqual(["new chat draft"])
    expect(JSON.parse(storage.getItem("agent-drafts:local")!)).toEqual(legacyBlob)
    expect(storage.getItem(LEGACY_DRAFTS_STORAGE_KEY)).toBeNull()

    saveSubChatDraft("chat1", "sub2", "typed later")
    const stored = JSON.parse(storage.getItem("agent-drafts:local")!)
    expect(stored["chat1:sub1"]).toEqual(legacyBlob["chat1:sub1"])
    expect(stored["chat1:sub2"].text).toBe("typed later")
    expect(storage.getItem(LEGACY_DRAFTS_STORAGE_KEY)).toBeNull()
  })

  it("never shows or writes the local profile's drafts for a server profile (offline included)", () => {
    applyRuntimeTargetStatus(server)
    storage.setItem(LEGACY_DRAFTS_STORAGE_KEY, JSON.stringify(legacyBlob))
    storage.setItem("agent-drafts:local", JSON.stringify(legacyBlob))
    expect(getDraftsStorageKey()).toBe("agent-drafts:srv/prof")

    expect(loadGlobalDrafts()).toEqual({})
    expect(getSubChatDraft("chat1", "sub1")).toBeNull()

    // Unsent drafts typed while the server is offline are preserved in this profile.
    saveSubChatDraft("chat1", "sub1", "written while offline")
    expect(JSON.parse(storage.getItem("agent-drafts:srv/prof")!)["chat1:sub1"].text).toBe("written while offline")
    expect(storage.getItem(LEGACY_DRAFTS_STORAGE_KEY)).toBe(JSON.stringify(legacyBlob))
    expect(storage.getItem("agent-drafts:local")).toBe(JSON.stringify(legacyBlob))
  })
})
