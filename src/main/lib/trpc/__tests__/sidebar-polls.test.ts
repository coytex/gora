/**
 * The sidebar's polls (`chats.getFileStats`, `chats.getPendingPlanApprovals`)
 * and the metadata-only chat read, against a synthetic profile whose
 * transcripts are megabytes: a repeated call must not read or parse a
 * transcript again. SQLite: run under Electron's Node.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { performance } from "node:perf_hooks"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

const LARGE = 100_000

/** A tool output of roughly `bytes` characters (what makes real transcripts huge). */
const filler = (bytes: number, seed: string) => `${seed} `.repeat(Math.ceil(bytes / (seed.length + 1)))

const user = (id: string, text = "do it") => ({ id, role: "user", parts: [{ type: "text", text }] })
const read = (id: string, bytes: number) => ({
  id,
  role: "assistant",
  parts: [{ type: "tool-Read", toolCallId: `${id}-r`, state: "output-available", input: { file_path: "/w/big.txt" }, output: filler(bytes, id) }],
})
const edits = (id: string) => ({
  id,
  role: "assistant",
  parts: [
    { type: "tool-Edit", toolCallId: `${id}-e`, input: { file_path: "/w/a.ts", old_string: "one\ntwo", new_string: "one\ntwo\nthree" } },
    { type: "tool-Write", toolCallId: `${id}-w`, input: { file_path: "/w/b.ts", content: "x\ny\nz\nw" } },
    // A session file is never counted.
    { type: "tool-Write", toolCallId: `${id}-s`, input: { file_path: "/p/claude-sessions/s.json", content: "{}" } },
  ],
})
const plan = (id: string) => ({
  id,
  role: "assistant",
  parts: [{ type: "tool-ExitPlanMode", toolCallId: `${id}-p`, input: { plan: "ship it" }, output: { approved: false } }],
})

describe.skipIf(!process.versions.electron)("sidebar polls on multi-megabyte transcripts", () => {
  let profileRoot: string
  let db: typeof import("../../db")
  let messages: typeof import("../../workspace-intelligence/sub-chat-messages")
  let caller: any
  const largeParses: number[] = []

  const allSubChats = ["edits", "reads", "plan", "plan-answered", "agent-plan", "empty"]

  /** Runs `fn`; returns how long it took and how many characters of large JSON it parsed. */
  const observe = async <T>(fn: () => Promise<T>) => {
    largeParses.length = 0
    const startedAt = performance.now()
    const result = await fn()
    return { result, ms: performance.now() - startedAt, parsedChars: largeParses.reduce((sum, n) => sum + n, 0) }
  }

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-sidebar-polls-"))
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
    db = await import("../../db")
    db.initDatabase()
    messages = await import("../../workspace-intelligence/sub-chat-messages")
    const now = new Date()
    const d = db.getDatabase()
    d.insert(db.projects).values({ id: "p", name: "P", path: "/tmp/p", createdAt: now, updatedAt: now }).run()
    for (const id of ["c-edits", "c-reads", "c-plan"]) {
      d.insert(db.chats).values({ id, name: id, projectId: "p", createdAt: now, updatedAt: now }).run()
    }
    const sub = (id: string, chatId: string, mode: string, transcript: unknown[]) =>
      d.insert(db.subChats).values({ id, name: id, chatId, mode, messages: JSON.stringify(transcript), createdAt: now, updatedAt: now }).run()
    // ~6 MB with two edited files, ~6 MB with none, ~3 MB waiting on a plan.
    sub("edits", "c-edits", "agent", [user("u1"), read("a1", 3_000_000), edits("a2"), read("a3", 3_000_000)])
    sub("reads", "c-reads", "agent", [user("u1"), read("a1", 6_000_000)])
    sub("plan", "c-plan", "plan", [user("u1"), read("a1", 3_000_000), plan("a2")])
    sub("plan-answered", "c-plan", "plan", [user("u1"), plan("a1"), user("u2", "go")])
    sub("agent-plan", "c-plan", "agent", [user("u1"), read("a1", 1_000_000), plan("a2")])
    sub("empty", "c-reads", "agent", [])

    const { chatsRouter } = await import("../routers/chats")
    const { createHeadlessContext } = await import("../index")
    caller = chatsRouter.createCaller(createHeadlessContext("test"))

    const parse = JSON.parse
    vi.spyOn(JSON, "parse").mockImplementation((text: string, reviver?: any) => {
      if (typeof text === "string" && text.length >= LARGE) largeParses.push(text.length)
      return parse(text, reviver)
    })
  })

  afterEach(() => {
    db.getSqlite().prepare("DELETE FROM hub_runtime WHERE key LIKE 'chat-attention:%'").run()
  })

  afterAll(() => {
    vi.restoreAllMocks()
    db.closeDatabase()
    rmSync(profileRoot, { recursive: true, force: true })
  })

  it("getFileStats: the first call reads the transcripts, a repeated call reads none", async () => {
    const first = await observe(() => caller.getFileStats({ openSubChatIds: allSubChats }))
    expect(first.result).toEqual(expect.arrayContaining([
      // a.ts: 3 new lines over 2 old; b.ts: a new 4-line file.
      { chatId: "c-edits", additions: 7, deletions: 2, fileCount: 2 },
      { chatId: "c-reads", additions: 0, deletions: 0, fileCount: 0 },
      { chatId: "c-plan", additions: 0, deletions: 0, fileCount: 0 },
    ]))
    expect(first.result).toHaveLength(3)
    expect(first.parsedChars).toBeGreaterThan(15_000_000)

    const repeats = []
    for (let i = 0; i < 5; i += 1) repeats.push(await observe(() => caller.getFileStats({ openSubChatIds: allSubChats })))
    for (const repeat of repeats) {
      expect(repeat.result).toEqual(first.result)
      expect(repeat.parsedChars).toBe(0)
    }
    const times = repeats.map((repeat) => repeat.ms).sort((a, b) => a - b)
    console.log(`[bench] getFileStats over 16 MB of transcripts: first ${first.ms.toFixed(1)} ms, repeated ${times[0]!.toFixed(2)}-${times.at(-1)!.toFixed(2)} ms`)
    expect(times[0]).toBeLessThan(first.ms / 10)
  })

  it("getFileStats: no transcript is read from the database on a repeated call", async () => {
    const { fileStatsCache } = await import("../../chat-file-stats")
    await caller.getFileStats({ openSubChatIds: allSubChats })
    const before = { ...fileStatsCache.stats }
    await caller.getFileStats({ openSubChatIds: allSubChats })
    // An unrelated write (anything on this connection) makes the next call re-check revisions only.
    db.getSqlite().prepare("UPDATE chats SET name = 'renamed' WHERE id = 'c-reads'").run()
    const afterWrite = await observe(() => caller.getFileStats({ openSubChatIds: allSubChats }))
    expect(afterWrite.parsedChars).toBe(0)
    expect(fileStatsCache.stats.reads).toBe(before.reads)
    expect(fileStatsCache.stats.bytesRead).toBe(before.bytesRead)
    expect(fileStatsCache.stats.hits).toBe(before.hits + 2 * allSubChats.length)
  })

  it("getFileStats: only a sub-chat whose transcript changed is read again", async () => {
    const { fileStatsCache } = await import("../../chat-file-stats")
    await caller.getFileStats({ openSubChatIds: allSubChats })
    const before = { ...fileStatsCache.stats }

    messages.appendSubChatMessages(db.getSqlite(), {
      subChatId: "empty",
      messages: [{ id: "n1", role: "assistant", parts: [{ type: "tool-Write", toolCallId: "n1-w", input: { file_path: "/w/new.ts", content: "a\nb" } }] }],
    })
    const changed = await observe(() => caller.getFileStats({ openSubChatIds: allSubChats }))
    expect(changed.result).toEqual(expect.arrayContaining([{ chatId: "c-reads", additions: 2, deletions: 0, fileCount: 1 }]))
    expect(changed.parsedChars).toBe(0) // the changed transcript is tiny; the 6 MB ones were not touched
    expect(fileStatsCache.stats.reads).toBe(before.reads + 1)

    // A write that skips the revision is still caught by the transcript's size.
    db.getSqlite().prepare("UPDATE sub_chats SET messages = '[]' WHERE id = 'empty'").run()
    const reset = await caller.getFileStats({ openSubChatIds: allSubChats })
    expect(reset).toEqual(expect.arrayContaining([{ chatId: "c-reads", additions: 0, deletions: 0, fileCount: 0 }]))
    expect(fileStatsCache.stats.reads).toBe(before.reads + 2)
  })

  it("getFileStats: archive mode lists only the chats that edited files", async () => {
    const stats = await caller.getFileStats({ chatIds: ["c-edits", "c-reads", "c-plan", "missing"] })
    expect(stats).toEqual([{ chatId: "c-edits", additions: 7, deletions: 2, fileCount: 2 }])
    const again = await observe(() => caller.getFileStats({ chatIds: ["c-edits", "c-reads", "c-plan"] }))
    expect(again.result).toEqual(stats)
    expect(again.parsedChars).toBe(0)
    expect(await caller.getFileStats({})).toEqual([])
    expect(await caller.getFileStats({ openSubChatIds: ["missing"] })).toEqual([])
  })

  it("getPendingPlanApprovals: reads only plan-mode transcripts, and only once", async () => {
    const first = await observe(() => caller.getPendingPlanApprovals({ openSubChatIds: allSubChats }))
    // `agent-plan` ends in a plan too, but agent mode never waits for approval.
    expect(first.result).toEqual([{ subChatId: "plan", chatId: "c-plan" }])
    // Only the 3 MB plan-mode transcript may have been parsed, never the agent-mode ones.
    expect(first.parsedChars).toBeLessThan(4_000_000)

    const repeat = await observe(() => caller.getPendingPlanApprovals({ openSubChatIds: allSubChats }))
    expect(repeat.result).toEqual(first.result)
    expect(repeat.parsedChars).toBe(0)
    console.log(`[bench] getPendingPlanApprovals: first ${first.ms.toFixed(1)} ms, repeated ${repeat.ms.toFixed(2)} ms`)
    expect(await caller.getPendingPlanApprovals({ openSubChatIds: [] })).toEqual([])
  })

  it("getPendingPlanApprovals: follows resolved marks, new messages and the mode", async () => {
    const ids = { openSubChatIds: allSubChats }
    const { markChatAttentionResolved } = await import("../../project-orchestrator/attention-marks")
    markChatAttentionResolved("plan", "a2")
    expect(await caller.getPendingPlanApprovals(ids)).toEqual([])
    markChatAttentionResolved("plan", "older")
    expect(await caller.getPendingPlanApprovals(ids)).toEqual([{ subChatId: "plan", chatId: "c-plan" }])

    // A plan-mode sub-chat that gets a plan starts waiting; an answer clears it.
    messages.appendSubChatMessages(db.getSqlite(), { subChatId: "plan-answered", messages: [plan("a9")] })
    expect(await caller.getPendingPlanApprovals(ids)).toEqual([
      { subChatId: "plan", chatId: "c-plan" },
      { subChatId: "plan-answered", chatId: "c-plan" },
    ])
    messages.appendSubChatMessages(db.getSqlite(), { subChatId: "plan-answered", messages: [user("u9", "ok")] })
    expect(await caller.getPendingPlanApprovals(ids)).toEqual([{ subChatId: "plan", chatId: "c-plan" }])

    await caller.updateSubChatMode({ id: "plan", mode: "agent" })
    expect(await caller.getPendingPlanApprovals(ids)).toEqual([])
    await caller.updateSubChatMode({ id: "plan", mode: "plan" })
    expect(await caller.getPendingPlanApprovals(ids)).toEqual([{ subChatId: "plan", chatId: "c-plan" }])
  })

  it("getMeta: the chat and its sub-chats without any transcript", async () => {
    const full = await caller.get({ id: "c-edits" })
    const meta = await observe(() => caller.getMeta({ chatId: "c-edits" }))
    const { subChats: fullSubChats, ...fullChat } = full
    const { subChats: metaSubChats, ...metaChat } = meta.result as any
    expect(metaChat).toEqual(fullChat)
    expect(metaSubChats).toHaveLength(1)

    // Every column `get` returns except the transcript, plus its size.
    const { messages: transcript, ...columns } = fullSubChats[0]
    expect(metaSubChats[0]).toEqual({ ...columns, messagesBytes: Buffer.byteLength(transcript, "utf8") })
    expect(metaSubChats[0].messagesBytes).toBeGreaterThan(6_000_000)
    expect(JSON.stringify(meta.result).length).toBeLessThan(5_000)
    expect(await caller.getMeta({ chatId: "missing" })).toBeNull()
  })

  it("getSubChatMessages: the transcript of one sub-chat, skipped when the caller already has that revision", async () => {
    const full = await caller.getSubChatMessages({ subChatId: "plan-answered" })
    expect(full.subChatId).toBe("plan-answered")
    expect(JSON.parse(full.messages).map((m: any) => m.id)).toEqual(["u1", "a1", "u2", "a9", "u9"])
    expect(full.revision).toBe(2)

    expect(await caller.getSubChatMessages({ subChatId: "plan-answered", knownRevision: full.revision }))
      .toEqual({ subChatId: "plan-answered", revision: full.revision, messages: null })
    const stale = await caller.getSubChatMessages({ subChatId: "plan-answered", knownRevision: full.revision - 1 })
    expect(stale.messages).toBe(full.messages)
    expect(await caller.getSubChatMessages({ subChatId: "missing" })).toBeNull()
    expect(await caller.getSubChatMessages({ subChatId: "missing", knownRevision: 0 })).toBeNull()
  })

  it("renaming, switching mode and resetting the session do not send the transcript back", async () => {
    const renamed = await caller.renameSubChat({ id: "edits", name: "Edits" })
    expect(renamed).toMatchObject({ id: "edits", name: "Edits", chatId: "c-edits" })
    const switched = await caller.updateSubChatMode({ id: "edits", mode: "agent" })
    const reset = await caller.updateSubChatSession({ id: "edits", sessionId: null })
    for (const row of [renamed, switched, reset]) {
      expect(row).not.toHaveProperty("messages")
      expect(JSON.stringify(row).length).toBeLessThan(2_000)
    }
    expect(await caller.renameSubChat({ id: "missing", name: "x" })).toBeUndefined()
  })

  it("getSubChat without messages does not carry the transcript", async () => {
    const light = await caller.getSubChat({ id: "edits", includeMessages: false })
    expect(light.messages).toBe("[]")
    expect(light).toMatchObject({ id: "edits", name: "Edits", chatId: "c-edits", mode: "agent", messageRevision: 0, chat: { id: "c-edits", project: { id: "p" } } })
    const full = await caller.getSubChat({ id: "edits" })
    expect(Object.keys(light).sort()).toEqual(Object.keys(full).sort())
    expect(full.messages.length).toBeGreaterThan(6_000_000)
  })
})
