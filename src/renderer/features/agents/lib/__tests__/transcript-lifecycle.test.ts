import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../../../lib/trpc", () => ({ trpc: {}, trpcClient: {} }))

import { applyRuntimeTargetStatus, resetRuntimeTargetForTests, type RuntimeTargetStatus } from "../../../../lib/runtime-target"
import { clearTranscriptCache, getTranscriptDisk, installTranscriptLifecycle, memoryTranscriptDisk, resetTranscriptLifecycleForTests, setTranscriptDiskForTests } from "../transcript-lifecycle"
import { clearTranscriptMemory, peekTranscript, setTranscript } from "../transcript-store"

const status = (over: Partial<RuntimeTargetStatus>): RuntimeTargetStatus =>
  ({ kind: "local", serverId: null, profileId: null, deviceId: null, baseUrl: null, sshHost: null, protocolVersion: 1, status: "local", lastError: null, tunnel: null, restartRequired: false, configured: { kind: "local" }, ...over }) as RuntimeTargetStatus

const put = () => setTranscript({ subChatId: "s1", chatId: "c1", revision: 1, messages: [{ id: "a" }], start: 0, total: 1, bytes: 10, source: "net" })

beforeEach(() => {
  resetRuntimeTargetForTests()
  resetTranscriptLifecycleForTests()
  clearTranscriptMemory()
})
afterEach(() => setTranscriptDiskForTests(undefined))

describe("the cache lives and dies with the profile", () => {
  it("sign-out or disconnect wipes memory and disk", async () => {
    const disk = memoryTranscriptDisk()
    setTranscriptDiskForTests(disk)
    await disk.putTranscript({ subChatId: "s1", chatId: "c1", revision: 1, text: "[]" })
    await disk.putMeta("c1", "{}")
    put()
    await clearTranscriptCache()
    expect(peekTranscript("s1")).toBeUndefined()
    expect(await disk.getTranscript("s1")).toBeNull()
    expect(await disk.getMeta("c1")).toBeNull()
  })

  it("a server that stops accepting this device wipes what it showed", async () => {
    applyRuntimeTargetStatus(status({ kind: "server", serverId: "s", profileId: "p", status: "connected" }))
    installTranscriptLifecycle()
    const disk = memoryTranscriptDisk()
    setTranscriptDiskForTests(disk)
    await disk.putTranscript({ subChatId: "s1", chatId: "c1", revision: 1, text: "[]" })
    put()
    applyRuntimeTargetStatus(status({ kind: "server", serverId: "s", profileId: "p", status: "unauthenticated" }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(peekTranscript("s1")).toBeUndefined()
    expect(await disk.getTranscript("s1")).toBeNull()
  })

  it("a change of server or profile drops the memory copy and starts a cache of its own", () => {
    applyRuntimeTargetStatus(status({ kind: "server", serverId: "s1", profileId: "p", status: "connected" }))
    installTranscriptLifecycle()
    const before = getTranscriptDisk()
    put()
    applyRuntimeTargetStatus(status({ kind: "server", serverId: "s2", profileId: "p", status: "connected" }))
    expect(peekTranscript("s1")).toBeUndefined()
    // no IndexedDB here: nothing persists, and nothing of the other profile is read
    expect(before).toBeNull()
    expect(getTranscriptDisk()).toBeNull()
  })
})
