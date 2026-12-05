import { describe, expect, it, vi } from "vitest"

vi.mock("../../../../lib/trpc", () => ({ trpc: {}, trpcClient: {} }))

import { composeChatDetail, composeSubChat, deriveOpenStatus, wantedSubChatIds } from "../chat-open"
import type { TranscriptEntry } from "../transcript-store"

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id, chatId: "c1", name: id, mode: "agent", streamId: null, messageRevision: 4, messagesBytes: 100,
  createdAt: new Date(1), updatedAt: new Date(2), ...extra,
})
const entry = (id: string, n: number, extra: Partial<TranscriptEntry> = {}): TranscriptEntry => ({
  subChatId: id, chatId: "c1", revision: 4, messages: Array.from({ length: n }, (_, i) => ({ id: `${id}-${i}`, role: "user", parts: [] })),
  start: 0, total: n, bytes: 10, source: "disk", ...extra,
})

describe("composing the chat the view reads", () => {
  it("a row without a transcript is not ready (no Chat may be built from it), with one it is", () => {
    expect(composeSubChat(row("s1") as never, undefined).transcriptReady).toBe(false)
    expect(composeSubChat(row("s1") as never, undefined).messages).toEqual([])
    const ready = composeSubChat(row("s1") as never, entry("s1", 3))
    expect(ready.transcriptReady).toBe(true)
    expect(ready.transcriptFromStore).toBe(true)
    expect(ready.messages).toHaveLength(3)
  })

  it("rows that carry their messages (optimistic new tab, older server) are ready without the store", () => {
    const inline = composeSubChat(row("s1", { messages: "[]" }) as never, undefined)
    expect(inline.transcriptReady).toBe(true)
    expect(inline.transcriptFromStore).toBe(false)
    expect(inline.messages).toEqual([])
  })

  it("exposes the loaded window of a paged transcript", () => {
    const paged = composeSubChat(row("s1") as never, entry("s1", 40, { start: 80, total: 120 }))
    expect(paged.transcriptStart).toBe(80)
    expect(paged.transcriptTotal).toBe(120)
  })

  it("keeps the identity of parts that did not change, so other tabs do not re-render", () => {
    const memo = new Map()
    const meta = { id: "c1", subChats: [row("s1"), row("s2")] } as never
    const entries = new Map([["s1", entry("s1", 2)]])
    const a = composeChatDetail(meta, (id) => entries.get(id), memo)!
    entries.set("s2", entry("s2", 1))
    const b = composeChatDetail(meta, (id) => entries.get(id), memo)!
    expect(b.subChats[0]).toBe(a.subChats[0])
    expect(b.subChats[1]).not.toBe(a.subChats[1])
    expect(b.subChats[1].transcriptReady).toBe(true)
  })

  it("a chat without a row is null", () => {
    expect(composeChatDetail(undefined, () => undefined, new Map())).toBeNull()
  })
})

describe("which transcripts a view loads", () => {
  it("the shown tab first, then split panes, pinned and the recent tabs, without repeats", () => {
    expect(
      wantedSubChatIds({ activeSubChatId: "b", splitPaneIds: ["b", "c"], pinnedSubChatIds: ["a"], openSubChatIds: ["a", "b", "c", "d", "e"] }),
    ).toEqual(["b", "c", "a", "d", "e"])
    // many pinned tabs do not all download on open
    expect(
      wantedSubChatIds({ activeSubChatId: "a", splitPaneIds: [], pinnedSubChatIds: ["p1", "p2", "p3", "p4", "p5"], openSubChatIds: [] }),
    ).toEqual(["a", "p1", "p2", "p3"])
    expect(wantedSubChatIds({ activeSubChatId: null, splitPaneIds: [], pinnedSubChatIds: [], openSubChatIds: [] })).toEqual([])
  })
})

describe("skeleton only without a cache", () => {
  const base = { rowMissing: false, shownMissing: false, syncError: null, rowError: null, fetching: false, syncing: 0 }

  it("nothing stored: the skeleton", () => {
    expect(deriveOpenStatus({ ...base, rowMissing: true, shownMissing: true })).toMatchObject({ isLoading: true, refreshing: false })
  })

  it("a stored row but no stored transcript for the shown tab: still the skeleton", () => {
    expect(deriveOpenStatus({ ...base, shownMissing: true, fetching: true })).toMatchObject({ isLoading: true })
  })

  it("everything stored: content at once, and only a refresh indicator while the server is asked", () => {
    const status = deriveOpenStatus({ ...base, fetching: true, syncing: 1 })
    expect(status).toEqual({ isLoading: false, refreshing: true, error: null })
    expect(deriveOpenStatus(base)).toEqual({ isLoading: false, refreshing: false, error: null })
  })

  it("a failed download with nothing stored is an error to retry, not an endless skeleton", () => {
    const boom = new Error("offline")
    expect(deriveOpenStatus({ ...base, shownMissing: true, syncError: boom })).toEqual({ isLoading: false, refreshing: false, error: boom })
    expect(deriveOpenStatus({ ...base, rowMissing: true, shownMissing: true, rowError: boom })).toMatchObject({ isLoading: false, error: boom })
  })

  it("a failed refresh with content stored shows the content, no error screen", () => {
    expect(deriveOpenStatus({ ...base, syncError: new Error("offline") })).toEqual({ isLoading: false, refreshing: false, error: null })
  })
})
