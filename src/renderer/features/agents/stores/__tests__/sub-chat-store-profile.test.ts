import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../../../contexts/WindowContext", () => ({ getWindowId: () => "main" }))
vi.mock("../../ui/agent-task-tools", () => ({ clearTaskSnapshotCache: () => {} }))
vi.mock("../sub-chat-runtime-cleanup", () => ({ clearSubChatRuntimeCaches: () => {} }))
vi.mock("../../atoms", () => ({
  getDefaultRatios: (n: number) => Array.from({ length: n }, () => 1 / n),
  addPaneRatio: (ratios: number[]) => [...ratios, 0].map(() => 1 / (ratios.length + 1)),
  removePaneRatio: (ratios: number[], index: number) => ratios.filter((_, i) => i !== index),
}))

import { applyRuntimeTargetStatus, resetRuntimeTargetForTests, type RuntimeTargetStatus } from "../../../../lib/runtime-target"
import { readOpenSubChatIds, useAgentSubChatStore } from "../sub-chat-store"

class MemoryStorage {
  readonly map = new Map<string, string>()
  get length() {
    return this.map.size
  }
  getItem(key: string) {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.map.set(key, value)
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null
  }
  clear() {
    this.map.clear()
  }
}

const local: RuntimeTargetStatus = {
  kind: "local", serverId: null, profileId: null, deviceId: null, baseUrl: null, sshHost: null,
  protocolVersion: 1, status: "local", lastError: null, tunnel: null, restartRequired: false, configured: { kind: "local" },
}
const server: RuntimeTargetStatus = {
  ...local, kind: "server", serverId: "srv", profileId: "prof", deviceId: "dev", status: "connected",
  configured: { kind: "server", serverId: "srv", profileId: "prof", deviceId: "dev", baseUrl: "http://127.0.0.1:1", protocolVersion: 1 },
}

let storage: MemoryStorage
beforeEach(() => {
  storage = new MemoryStorage()
  vi.stubGlobal("localStorage", storage)
  vi.stubGlobal("window", { dispatchEvent: () => true })
  resetRuntimeTargetForTests()
  useAgentSubChatStore.getState().reset()
})
afterEach(() => {
  vi.unstubAllGlobals()
  resetRuntimeTargetForTests()
})

describe("sub-chat tabs are persisted per window and profile", () => {
  it("restores an existing local user's tabs from the legacy window key and moves them once", () => {
    applyRuntimeTargetStatus(local)
    storage.setItem("main:agent-open-sub-chats-chat1", JSON.stringify(["s1", "s2"]))
    storage.setItem("main:agent-active-sub-chats-chat1", JSON.stringify("s2"))
    storage.setItem("main:agent-pinned-sub-chats-chat1", JSON.stringify(["s1"]))

    useAgentSubChatStore.getState().setChatId("chat1")
    const state = useAgentSubChatStore.getState()
    expect(state.openSubChatIds).toEqual(["s1", "s2"])
    expect(state.activeSubChatId).toBe("s2")
    expect(state.pinnedSubChatIds).toEqual(["s1"])

    expect(storage.getItem("main:local:agent-open-sub-chats-chat1")).toBe(JSON.stringify(["s1", "s2"]))
    expect(storage.getItem("main:agent-open-sub-chats-chat1")).toBeNull()
    expect(storage.getItem("main:agent-active-sub-chats-chat1")).toBeNull()

    // New writes go to the scoped key only; the sidebar reader sees them.
    useAgentSubChatStore.getState().addToOpenSubChats("s3")
    expect(JSON.parse(storage.getItem("main:local:agent-open-sub-chats-chat1")!)).toEqual(["s1", "s2", "s3"])
    expect(storage.getItem("main:agent-open-sub-chats-chat1")).toBeNull()
    expect(readOpenSubChatIds("chat1")).toEqual(["s1", "s2", "s3"])
  })

  it("migrates the older un-prefixed key as before (local profile)", () => {
    applyRuntimeTargetStatus(local)
    storage.setItem("agent-open-sub-chats-chat2", JSON.stringify(["old"]))
    useAgentSubChatStore.getState().setChatId("chat2")
    expect(useAgentSubChatStore.getState().openSubChatIds).toEqual(["old"])
    expect(storage.getItem("main:local:agent-open-sub-chats-chat2")).toBe(JSON.stringify(["old"]))
  })

  it("gives a server profile its own tabs and leaves the local profile's keys alone", () => {
    applyRuntimeTargetStatus(server)
    storage.setItem("main:agent-open-sub-chats-chat1", JSON.stringify(["s1", "s2"]))
    storage.setItem("main:agent-active-sub-chats-chat1", JSON.stringify("s2"))
    storage.setItem("main:local:agent-open-sub-chats-chat1", JSON.stringify(["l1"]))

    useAgentSubChatStore.getState().setChatId("chat1")
    expect(useAgentSubChatStore.getState().openSubChatIds).toEqual([])
    expect(useAgentSubChatStore.getState().activeSubChatId).toBeNull()
    expect(readOpenSubChatIds("chat1")).toEqual([])

    useAgentSubChatStore.getState().addToOpenSubChats("server-sub")
    useAgentSubChatStore.getState().setActiveSubChat("server-sub")
    expect(JSON.parse(storage.getItem("main:srv/prof:agent-open-sub-chats-chat1")!)).toEqual(["server-sub"])
    expect(storage.getItem("main:srv/prof:agent-active-sub-chats-chat1")).toBe(JSON.stringify("server-sub"))
    expect(storage.getItem("main:agent-open-sub-chats-chat1")).toBe(JSON.stringify(["s1", "s2"]))
    expect(storage.getItem("main:local:agent-open-sub-chats-chat1")).toBe(JSON.stringify(["l1"]))
  })
})
