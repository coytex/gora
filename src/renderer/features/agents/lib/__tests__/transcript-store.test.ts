import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../../../lib/trpc", () => ({ trpc: {}, trpcClient: {} }))

import { clearParsedTranscripts } from "../chat-detail"
import { createMemoryBackend, PersistentTranscriptCache } from "../transcript-cache"
import {
  clearTranscriptMemory,
  commitOlderPage,
  fetchOlderPage,
  DISK_READ_WAIT_MS,
  firstPageLimit,
  isTranscriptDownloading,
  noteFullTranscript,
  noteLiveTranscript,
  olderPageLimit,
  PAGE_TARGET_BYTES,
  PAGE_THRESHOLD_BYTES,
  peekTranscript,
  setTranscript,
  setTranscriptProtection,
  shouldRecreateForStream,
  shouldSwapTranscript,
  syncTranscript,
  type TranscriptClient,
  windowOffset,
  type TranscriptEntry,
} from "../transcript-store"

const message = (id: string, text = "hello") => ({ id, role: "assistant", parts: [{ type: "text", text }] })
const text = (ids: string[], body = "hello") => JSON.stringify(ids.map((id) => message(id, body)))

function fakeClient(server: { revision: number; ids: string[]; body?: string }) {
  const getMessages = vi.fn(async (input: { subChatId: string; knownRevision?: number }) =>
    input.knownRevision === server.revision
      ? { subChatId: input.subChatId, revision: server.revision, messages: null }
      : { subChatId: input.subChatId, revision: server.revision, messages: text(server.ids, server.body) },
  )
  const getPage = vi.fn(async (input: { id: string; before?: number; limit: number; maxBytes?: number }) => {
    const end = Math.min(input.before ?? server.ids.length, server.ids.length)
    const start = Math.max(0, end - input.limit)
    return {
      messages: server.ids.slice(start, end).map((id) => message(id, server.body)),
      start,
      total: server.ids.length,
      hasMore: start > 0,
      revision: server.revision,
    }
  })
  return { client: { getMessages, getPage } satisfies TranscriptClient, getMessages, getPage }
}

const ids10 = () => Array.from({ length: 10 }, (_, i) => `m${i}`)
const idsOf = (entry: TranscriptEntry | undefined) => entry?.messages.map((m) => m.id)
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const freshDisk = () => new PersistentTranscriptCache(createMemoryBackend())

beforeEach(() => {
  clearTranscriptMemory()
  clearParsedTranscripts()
  setTranscriptProtection(() => new Set())
})

describe("opening from the cache", () => {
  it("a stored copy at the row's revision renders with no network call at all", async () => {
    const disk = freshDisk()
    await disk.putTranscript({ subChatId: "s1", chatId: "c1", revision: 5, text: text(["a", "b"]) })
    const { client, getMessages, getPage } = fakeClient({ revision: 5, ids: ["a", "b"] })
    const result = await syncTranscript({ subChatId: "s1", chatId: "c1", revision: 5, bytes: 1_000, client, disk })
    expect(result.upToDate).toBe(true)
    expect(result.downloadedBytes).toBe(0)
    expect(idsOf(peekTranscript("s1"))).toEqual(["a", "b"])
    expect(getMessages).not.toHaveBeenCalled()
    expect(getPage).not.toHaveBeenCalled()
  })

  it("the stored copy is published before the row is known (disk only, nothing asked of the server)", async () => {
    const disk = freshDisk()
    await disk.putTranscript({ subChatId: "s1", chatId: "c1", revision: 5, text: text(["a"]) })
    const { client, getMessages } = fakeClient({ revision: 9, ids: ["a", "b"] })
    const result = await syncTranscript({ subChatId: "s1", chatId: "c1", client, disk })
    expect(result.entry?.source).toBe("disk")
    expect(idsOf(peekTranscript("s1"))).toEqual(["a"])
    expect(getMessages).not.toHaveBeenCalled()
  })

  it("a copy kept in memory needs neither disk nor network", async () => {
    const disk = freshDisk()
    const getTranscript = vi.spyOn(disk, "getTranscript")
    setTranscript({ subChatId: "s1", chatId: "c1", revision: 2, messages: [message("a")], start: 0, total: 1, bytes: 10, source: "net" })
    const { client, getMessages } = fakeClient({ revision: 2, ids: ["a"] })
    const result = await syncTranscript({ subChatId: "s1", chatId: "c1", revision: 2, client, disk })
    expect(result.upToDate).toBe(true)
    expect(getTranscript).not.toHaveBeenCalled()
    expect(getMessages).not.toHaveBeenCalled()
  })

  it("a copy of another chat's sub-chat id is never used", async () => {
    const disk = freshDisk()
    await disk.putTranscript({ subChatId: "s1", chatId: "other", revision: 5, text: text(["secret"]) })
    const { client } = fakeClient({ revision: 5, ids: ["a"] })
    await syncTranscript({ subChatId: "s1", chatId: "c1", client, disk })
    expect(peekTranscript("s1")).toBeUndefined()
  })
})

describe("revalidation by revision", () => {
  it("revision unchanged on the server: the transcript is not downloaded", async () => {
    // The row said 6 (e.g. a refetch raced), but the server still holds the copy we have (knownRevision answers null).
    const disk = freshDisk()
    await disk.putTranscript({ subChatId: "s1", chatId: "c1", revision: 5, text: text(["a", "b"]) })
    const { client, getMessages } = fakeClient({ revision: 5, ids: ["a", "b"] })
    const result = await syncTranscript({ subChatId: "s1", chatId: "c1", revision: 6, client, disk })
    expect(getMessages).toHaveBeenCalledWith({ subChatId: "s1", knownRevision: 5 })
    expect(result.downloadedBytes).toBe(0)
    expect(idsOf(result.entry)).toEqual(["a", "b"])
    expect(result.entry?.revision).toBe(5)
  })

  it("revision changed: the new transcript is downloaded, swapped in and stored for the next launch", async () => {
    const disk = freshDisk()
    await disk.putTranscript({ subChatId: "s1", chatId: "c1", revision: 5, text: text(["a"]) })
    const { client, getMessages } = fakeClient({ revision: 7, ids: ["a", "b", "c"] })
    const result = await syncTranscript({ subChatId: "s1", chatId: "c1", revision: 7, bytes: 500, client, disk })
    expect(getMessages).toHaveBeenCalledTimes(1)
    expect(result.downloadedBytes).toBeGreaterThan(0)
    expect(idsOf(peekTranscript("s1"))).toEqual(["a", "b", "c"])
    expect(peekTranscript("s1")?.revision).toBe(7)
    await flush()
    expect((await disk.getTranscript("s1"))?.revision).toBe(7)
  })

  it("nothing stored: the first open downloads once; the same call from two views shares one request", async () => {
    const { client, getMessages } = fakeClient({ revision: 3, ids: ["a"] })
    const [x, y] = await Promise.all([
      syncTranscript({ subChatId: "s1", chatId: "c1", revision: 3, client, disk: null }),
      syncTranscript({ subChatId: "s1", chatId: "c1", revision: 3, client, disk: null }),
    ])
    expect(getMessages).toHaveBeenCalledTimes(1)
    expect(x.entry).toBe(y.entry)
  })

  it("a failed download keeps the stored copy on screen and reports the failure", async () => {
    const disk = freshDisk()
    await disk.putTranscript({ subChatId: "s1", chatId: "c1", revision: 5, text: text(["a"]) })
    const client: TranscriptClient = { getMessages: vi.fn().mockRejectedValue(new Error("offline")), getPage: vi.fn() }
    await expect(syncTranscript({ subChatId: "s1", chatId: "c1", revision: 6, client, disk })).rejects.toThrow("offline")
    expect(idsOf(peekTranscript("s1"))).toEqual(["a"])
  })
})

describe("a Chat that streams stays authoritative", () => {
  it("a download that finishes after the Chat finished a turn does not replace the live messages", async () => {
    const live = [message("a"), message("b", "the new answer")]
    const { client } = fakeClient({ revision: 4, ids: ["a"] })
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const slow: TranscriptClient = { ...client, getMessages: async (input) => { await gate; return client.getMessages(input) } }
    const pending = syncTranscript({ subChatId: "s1", chatId: "c1", revision: 4, client: slow, disk: null })
    await noteLiveTranscript({ subChatId: "s1", chatId: "c1", messages: live, client: { getMessages: vi.fn(), getPage: vi.fn().mockResolvedValue(null) }, disk: null })
    release()
    await pending
    expect(peekTranscript("s1")?.source).toBe("live")
    expect(idsOf(peekTranscript("s1"))).toEqual(["a", "b"])
  })

  it("a finished turn becomes the stored transcript and its revision is read back without downloading", async () => {
    const disk = freshDisk()
    const messages = [message("a"), message("b")]
    const { client, getPage, getMessages } = fakeClient({ revision: 9, ids: ["a", "b"] })
    await noteLiveTranscript({ subChatId: "s1", chatId: "c1", messages, client, disk, bytes: 400 })
    expect(getPage).toHaveBeenCalledWith({ id: "s1", limit: 1 })
    expect(peekTranscript("s1")?.revision).toBe(9)
    const result = await syncTranscript({ subChatId: "s1", chatId: "c1", revision: 9, client, disk })
    expect(result.upToDate).toBe(true)
    expect(getMessages).not.toHaveBeenCalled()
    expect((await disk.getTranscript("s1"))?.revision).toBe(9)
  })

  it("a revision refetch right after the turn waits for the read-back instead of downloading again", async () => {
    const { client, getMessages } = fakeClient({ revision: 9, ids: ["a", "b"] })
    const confirm = noteLiveTranscript({ subChatId: "s1", chatId: "c1", messages: [message("a"), message("b")], client, disk: null, bytes: 400 })
    const result = await syncTranscript({ subChatId: "s1", chatId: "c1", revision: 9, client, disk: null })
    await confirm
    expect(result.upToDate).toBe(true)
    expect(getMessages).not.toHaveBeenCalled()
  })

  it("when the server's transcript is not the same (another device wrote too) the unconfirmed live copy is replaced by a later download, once", async () => {
    const { client, getMessages } = fakeClient({ revision: 11, ids: ["a", "b", "zzz"] })
    await noteLiveTranscript({ subChatId: "s1", chatId: "c1", messages: [message("a"), message("b")], client, disk: null, bytes: 400 })
    expect(peekTranscript("s1")?.revision).toBeNull()
    await syncTranscript({ subChatId: "s1", chatId: "c1", revision: 11, client, disk: null })
    expect(peekTranscript("s1")?.source).toBe("net")
    expect(idsOf(peekTranscript("s1"))).toEqual(["a", "b", "zzz"])
    // the next open of the same revision downloads nothing
    getMessages.mockClear()
    const again = await syncTranscript({ subChatId: "s1", chatId: "c1", revision: 11, client, disk: null })
    expect(again.upToDate).toBe(true)
    expect(getMessages).not.toHaveBeenCalled()
  })

  it("a live copy stored AFTER a download began still wins over that download", async () => {
    const { client } = fakeClient({ revision: 11, ids: ["a"] })
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const slow: TranscriptClient = { ...client, getMessages: async (input) => { await gate; return client.getMessages(input) } }
    const pending = syncTranscript({ subChatId: "s1", chatId: "c1", revision: 11, client: slow, disk: null })
    await noteLiveTranscript({ subChatId: "s1", chatId: "c1", messages: [message("a"), message("b")], client: { getMessages: vi.fn(), getPage: vi.fn().mockResolvedValue(null) }, disk: null })
    release()
    await pending
    expect(idsOf(peekTranscript("s1"))).toEqual(["a", "b"])
  })

  it("does not confirm a giant transcript (reading it back would load the server)", async () => {
    const { client, getPage } = fakeClient({ revision: 9, ids: ["a"] })
    await noteLiveTranscript({ subChatId: "s1", chatId: "c1", messages: [message("a")], client, disk: null, bytes: 50 * 1024 * 1024 })
    expect(getPage).not.toHaveBeenCalled()
    expect(peekTranscript("s1")?.revision).toBeNull()
  })
})

describe("when a Chat may take newer data", () => {
  const idle = { status: "ready", messages: [{ id: "a" }, { id: "b" }] }
  const seeded = { revision: 5, length: 2, lastId: "b" }
  const fresh = { revision: 7, source: "net" as const }

  it("swaps an idle, untouched Chat to the newer revision", () => {
    expect(shouldSwapTranscript({ seeded, fresh, chat: idle, streaming: false, queued: 0 })).toBe(true)
  })

  it("never swaps a streaming Chat, a submitted one, or one with queued sends", () => {
    expect(shouldSwapTranscript({ seeded, fresh, chat: { ...idle, status: "streaming" }, streaming: true, queued: 0 })).toBe(false)
    expect(shouldSwapTranscript({ seeded, fresh, chat: { ...idle, status: "submitted" }, streaming: false, queued: 0 })).toBe(false)
    expect(shouldSwapTranscript({ seeded, fresh, chat: idle, streaming: false, queued: 1 })).toBe(false)
  })

  it("never swaps a Chat that has messages of its own since it was seeded", () => {
    expect(shouldSwapTranscript({ seeded, fresh, chat: { status: "ready", messages: [{ id: "a" }, { id: "b" }, { id: "c" }] }, streaming: false, queued: 0 })).toBe(false)
    expect(shouldSwapTranscript({ seeded, fresh, chat: { status: "ready", messages: [{ id: "a" }, { id: "x" }] }, streaming: false, queued: 0 })).toBe(false)
  })

  it("never swaps for the same revision, an unconfirmed live copy, or a Chat that was not seeded from a stored copy", () => {
    expect(shouldSwapTranscript({ seeded, fresh: { revision: 5, source: "net" }, chat: idle, streaming: false, queued: 0 })).toBe(false)
    expect(shouldSwapTranscript({ seeded, fresh: { revision: null, source: "live" }, chat: idle, streaming: false, queued: 0 })).toBe(false)
    expect(shouldSwapTranscript({ seeded: undefined, fresh, chat: idle, streaming: false, queued: 0 })).toBe(false)
  })

  it("a Chat seeded from an unconfirmed live copy takes the server's revision while it is idle and untouched", () => {
    expect(shouldSwapTranscript({ seeded: { ...seeded, revision: null }, fresh, chat: idle, streaming: false, queued: 0 })).toBe(true)
    expect(shouldSwapTranscript({ seeded: { ...seeded, revision: null }, fresh, chat: { status: "streaming", messages: idle.messages }, streaming: true, queued: 0 })).toBe(false)
  })

  it("recreates an idle Chat that was made from an unconfirmed row when the row names a run, and only then", () => {
    const stale = { ...seeded, staleMeta: true, streamId: null }
    expect(shouldRecreateForStream({ seeded: stale, freshStreamId: "run-1", chat: idle, streaming: false, queued: 0 })).toBe(true)
    expect(shouldRecreateForStream({ seeded: stale, freshStreamId: null, chat: idle, streaming: false, queued: 0 })).toBe(false)
    expect(shouldRecreateForStream({ seeded: { ...stale, staleMeta: false }, freshStreamId: "run-1", chat: idle, streaming: false, queued: 0 })).toBe(false)
    expect(shouldRecreateForStream({ seeded: stale, freshStreamId: "run-1", chat: { ...idle, status: "streaming" }, streaming: true, queued: 0 })).toBe(false)
  })
})

describe("very large transcripts open as their last page", () => {
  it("asks for a page, not the whole transcript, and keeps the window", async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `m${i}`)
    const { client, getMessages, getPage } = fakeClient({ revision: 3, ids })
    const result = await syncTranscript({ subChatId: "s1", chatId: "c1", revision: 3, bytes: PAGE_THRESHOLD_BYTES + 1, client, disk: freshDisk() })
    expect(getMessages).not.toHaveBeenCalled()
    expect(getPage).toHaveBeenCalledWith({ id: "s1", limit: 40, maxBytes: PAGE_TARGET_BYTES })
    expect(result.entry?.start).toBe(80)
    expect(result.entry?.total).toBe(120)
    expect(idsOf(result.entry)?.[0]).toBe("m80")
    expect(idsOf(result.entry)?.at(-1)).toBe("m119")
  })

  it("a stored last page at the row's revision opens with no call; only the page is stored", async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `m${i}`)
    const disk = freshDisk()
    const first = fakeClient({ revision: 3, ids })
    await syncTranscript({ subChatId: "s1", chatId: "c1", revision: 3, bytes: PAGE_THRESHOLD_BYTES + 1, client: first.client, disk })
    await flush()
    clearTranscriptMemory()
    const again = fakeClient({ revision: 3, ids })
    const result = await syncTranscript({ subChatId: "s1", chatId: "c1", revision: 3, bytes: PAGE_THRESHOLD_BYTES + 1, client: again.client, disk })
    expect(result.upToDate).toBe(true)
    expect(again.getPage).not.toHaveBeenCalled()
    expect(result.entry?.start).toBe(80)
    expect(result.entry?.messages).toHaveLength(40)
  })

  it("older pages come when asked, in order, and extend the window", async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `m${i}`)
    const { client, getPage } = fakeClient({ revision: 3, ids })
    await syncTranscript({ subChatId: "s1", chatId: "c1", revision: 3, bytes: PAGE_THRESHOLD_BYTES + 1, client, disk: null })
    const page = await fetchOlderPage("s1", client, 80)
    expect(getPage).toHaveBeenLastCalledWith({ id: "s1", before: 80, limit: expect.any(Number), maxBytes: PAGE_TARGET_BYTES })
    expect(page?.older.map((m) => m.id)[0]).toBe("m40")
    expect(page?.start).toBe(40)
    commitOlderPage("s1", page!)
    expect(peekTranscript("s1")?.start).toBe(40)
    expect(peekTranscript("s1")?.messages).toHaveLength(80)
    const earliest = await fetchOlderPage("s1", client, 40)
    commitOlderPage("s1", earliest!)
    expect(peekTranscript("s1")?.start).toBe(0)
    expect(await fetchOlderPage("s1", client, 0)).toBeNull()
  })

  it("an older page of a transcript that was rewritten meanwhile is refused", async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `m${i}`)
    const { client } = fakeClient({ revision: 3, ids })
    await syncTranscript({ subChatId: "s1", chatId: "c1", revision: 3, bytes: PAGE_THRESHOLD_BYTES + 1, client, disk: null })
    const rewritten = fakeClient({ revision: 4, ids })
    expect(await fetchOlderPage("s1", rewritten.client, 80)).toBeNull()
  })

  it("a page that does not line up with the loaded window is not committed", () => {
    setTranscript({ subChatId: "s1", chatId: "c1", revision: 3, messages: [message("m80")], start: 80, total: 120, bytes: 10, source: "net" })
    commitOlderPage("s1", { older: [message("m1")], start: 1 })
    expect(peekTranscript("s1")?.start).toBe(80)
  })

  it("pages shrink when the messages are huge", () => {
    expect(firstPageLimit(3 * 1024 * 1024)).toBe(40)
    expect(firstPageLimit(20 * 1024 * 1024)).toBe(10)
    expect(firstPageLimit(160 * 1024 * 1024)).toBe(3)
    expect(olderPageLimit(40 * 100_000, 40)).toBe(31)
    expect(olderPageLimit(10 * 10 * 1024 * 1024, 10)).toBe(1)
  })
})

describe("a Chat that holds the whole transcript", () => {
  const paged = (ids: string[], start: number, total: number, extra: Partial<TranscriptEntry> = {}): TranscriptEntry => ({
    subChatId: "s1", chatId: "c1", revision: 5, messages: ids.map((id) => message(id)), start, total, bytes: 100, source: "net", ...extra,
  })

  it("a full replacement (reconnect hydrate, headless mirror, rollback) resets a paged entry to start 0", () => {
    setTranscript(paged(["m8", "m9"], 8, 10))
    noteFullTranscript({ subChatId: "s1", messages: ids10().map((id) => message(id)), revision: 7 })
    const entry = peekTranscript("s1")!
    expect(entry.start).toBe(0)
    expect(entry.total).toBe(10)
    expect(entry.messages).toHaveLength(10)
    expect(entry.revision).toBe(7)
    expect(entry.source).toBe("net")
  })

  it("without a known revision the full copy is live and unconfirmed", () => {
    setTranscript(paged(["m8", "m9"], 8, 10))
    noteFullTranscript({ subChatId: "s1", messages: ids10().map((id) => message(id)) })
    expect(peekTranscript("s1")).toMatchObject({ start: 0, revision: null, source: "live" })
  })

  it("an entry that was not paged is left alone", () => {
    const whole = paged(["m0", "m1"], 0, 2)
    setTranscript(whole)
    noteFullTranscript({ subChatId: "s1", messages: [message("m0"), message("m1"), message("m2")], revision: 9 })
    expect(peekTranscript("s1")).toBe(whole)
  })

  it("the fork index of a paged view counts from the window's start, and only while the window is what the Chat shows", () => {
    setTranscript(paged(["m8", "m9"], 8, 10))
    expect(windowOffset("s1", "m8")).toBe(8)
    expect(windowOffset("s1", "m0")).toBe(0)
    expect(windowOffset("s1", undefined)).toBe(0)
    expect(windowOffset("nope", "m8")).toBe(0)
  })
})

describe("a stalled disk", () => {
  it("does not hold the network back", async () => {
    vi.useFakeTimers()
    try {
      const { client, getMessages } = fakeClient({ revision: 4, ids: ["a"] })
      const stalled = { getTranscript: () => new Promise<never>(() => {}), putTranscript: vi.fn().mockResolvedValue(null) }
      const pending = syncTranscript({ subChatId: "s1", chatId: "c1", revision: 4, client, disk: stalled })
      await vi.advanceTimersByTimeAsync(DISK_READ_WAIT_MS + 10)
      const result = await pending
      expect(getMessages).toHaveBeenCalled()
      expect(idsOf(result.entry)).toEqual(["a"])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("a reply while a newer transcript downloads", () => {
  it("is reported as downloading only while a download over a shown copy runs", async () => {
    setTranscript({ subChatId: "s1", chatId: "c1", revision: 3, messages: [message("a")], start: 0, total: 1, bytes: 10, source: "disk" })
    const { client } = fakeClient({ revision: 4, ids: ["a", "b"] })
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const slow: TranscriptClient = { ...client, getMessages: async (input) => { await gate; return client.getMessages(input) } }
    const pending = syncTranscript({ subChatId: "s1", chatId: "c1", revision: 4, client: slow, disk: null })
    await flush()
    expect(isTranscriptDownloading("s1")).toBe(true)
    release()
    await pending
    expect(isTranscriptDownloading("s1")).toBe(false)
  })

  it("an up-to-date copy never counts as downloading", async () => {
    setTranscript({ subChatId: "s1", chatId: "c1", revision: 4, messages: [message("a")], start: 0, total: 1, bytes: 10, source: "disk" })
    const { client } = fakeClient({ revision: 4, ids: ["a"] })
    const pending = syncTranscript({ subChatId: "s1", chatId: "c1", revision: 4, client, disk: null })
    expect(isTranscriptDownloading("s1")).toBe(false)
    await pending
  })
})

describe("memory bound", () => {
  it("counts a live entry without a known size by its messages, so it cannot be free", async () => {
    await noteLiveTranscript({ subChatId: "s1", chatId: "c1", messages: [message("a"), message("b")], client: { getMessages: vi.fn(), getPage: vi.fn().mockResolvedValue(null) }, disk: null })
    expect(peekTranscript("s1")!.bytes).toBeGreaterThan(0)
  })

  it("keeps the most recently used sub-chats and never drops one that has a live Chat", () => {
    setTranscriptProtection(() => new Set(["s0"]))
    for (let i = 0; i < 30; i++) {
      setTranscript({ subChatId: `s${i}`, chatId: "c1", revision: 1, messages: [], start: 0, total: 0, bytes: 10, source: "net" })
    }
    expect(peekTranscript("s0")).toBeDefined()
    expect(peekTranscript("s1")).toBeUndefined()
    expect(peekTranscript("s29")).toBeDefined()
  })
})
