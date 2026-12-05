/**
 * Contract C1 over tRPC: compact pages, tool parts, chats.get without transcripts,
 * the parsed-transcript cache. SQLite: run under Electron's Node.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

describe.skipIf(!process.versions.electron)("transcript size: compact pages and tool parts", () => {
  let profileRoot: string
  let db: typeof import("../../db")
  let caller: any
  let cacheModule: typeof import("../../parsed-transcript-cache")
  const now = new Date()

  const text = (id: string, role: string, t: string) => ({ id, role, parts: [{ type: "text", text: t }] })
  const messages = [
    ...Array.from({ length: 30 }, (_, i) => text(`m${i}`, i % 2 ? "assistant" : "user", `t${i}`)),
    { id: "big", role: "assistant", parts: [{ type: "text", text: "done" }, { type: "tool-Read", toolCallId: "r", state: "output-available", input: { file_path: "/w/x" }, output: "y".repeat(20_000_000), result: "y".repeat(20_000_000) }] },
    text("after", "user", "thanks"),
  ]

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-compact-page-"))
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
    db = await import("../../db")
    db.initDatabase()
    db.getDatabase().insert(db.projects).values({ id: "p", name: "P", path: "/tmp/p", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.chats).values({ id: "c", name: "C", projectId: "p", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.subChats).values({ id: "s", name: "S", chatId: "c", messages: JSON.stringify(messages), createdAt: now, updatedAt: now }).run()
    cacheModule = await import("../../parsed-transcript-cache")
    const { chatsRouter } = await import("../routers/chats")
    const { createHeadlessContext } = await import("../index")
    caller = chatsRouter.createCaller(createHeadlessContext("test"))
  })

  afterAll(() => {
    db.closeDatabase()
    rmSync(profileRoot, { recursive: true, force: true })
  })

  it("a compact page with a 20 MB tool output stays under 600 KB", async () => {
    const page = await caller.getSubChatMessagesPage({ id: "s", compact: true })
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(600_000)
    const big = page.messages.find((m: any) => m.id === "big")
    expect(big.parts[1].output.__goraTruncated).toBe(true)
    expect(big.parts[1].output.bytes).toBeGreaterThan(20_000_000)
    expect(page.nextBefore).toBe(page.start)
    expect(page.total).toBe(32)
  })

  it("a page without compact but with maxBytes is bounded and carries whole messages", async () => {
    const page = await caller.getSubChatMessagesPage({ id: "s", maxBytes: 4096 })
    expect(page.messages.map((m: any) => m.id)).toEqual(["after"])
    expect(page.hasMore).toBe(true)
    const older = await caller.getSubChatMessagesPage({ id: "s", before: page.nextBefore, maxBytes: 4096 })
    expect(older.messages).toHaveLength(1)
    expect(older.messages[0].parts[1].output).toHaveLength(20_000_000)
  })

  it("pages round-trip through nextBefore without gaps", async () => {
    const seen: string[] = []
    let before: number | undefined
    for (let guard = 0; guard < 50; guard++) {
      const page = await caller.getSubChatMessagesPage({ id: "s", compact: true, limit: 7, before, maxBytes: 4096 })
      seen.unshift(...page.messages.map((m: any) => m.id))
      expect(page.nextBefore).toBe(page.start)
      if (!page.hasMore) break
      before = page.nextBefore
    }
    expect(seen).toEqual(messages.map((m) => m.id))
  })

  it("the plain page is unchanged and also reports nextBefore", async () => {
    const page = await caller.getSubChatMessagesPage({ id: "s", limit: 5 })
    expect(page).toMatchObject({ start: 27, total: 32, hasMore: true, nextBefore: 27 })
    expect(page.messages).toHaveLength(5)
  })

  it("getSubChatToolPart returns the part with each field capped at 256 KiB", async () => {
    const result = await caller.getSubChatToolPart({ id: "s", messageIndex: 30, partIndex: 1 })
    expect(result.truncated).toBe(true)
    expect(result.part.type).toBe("tool-Read")
    expect(result.part.input).toEqual({ file_path: "/w/x" })
    expect(Buffer.byteLength(result.part.output)).toBe(262_144)
    expect(Buffer.byteLength(result.part.result)).toBe(262_144)
    const small = await caller.getSubChatToolPart({ id: "s", messageIndex: 0, partIndex: 0 })
    expect(small).toEqual({ part: messages[0]!.parts[0], truncated: false })
    expect(await caller.getSubChatToolPart({ id: "s", messageIndex: 99, partIndex: 0 })).toBeNull()
    expect(await caller.getSubChatToolPart({ id: "s", messageIndex: 0, partIndex: 9 })).toBeNull()
    expect(await caller.getSubChatToolPart({ id: "nope", messageIndex: 0, partIndex: 0 })).toBeNull()
  })

  it("a revision change invalidates the parsed cache; an unchanged revision is served without re-parsing", async () => {
    // A transcript under the 32 MB native-read threshold (the 40 MB `s` is read natively, see the tests below).
    const sqlite = db.getSqlite()
    const base = [...messages.slice(0, 30), { id: "mid", role: "assistant", parts: [{ type: "tool-Read", toolCallId: "r2", state: "output-available", input: {}, output: "y".repeat(3_000_000) }] }]
    sqlite.prepare("INSERT INTO sub_chats (id, name, chat_id, messages, created_at, updated_at) VALUES ('s2', 's2', 'c', ?, 0, 0)").run(JSON.stringify(base))
    const parse = vi.spyOn(JSON, "parse")
    const before = cacheModule.parsedTranscriptCache.stats()
    await caller.getSubChatMessagesPage({ id: "s2", limit: 3 })
    await caller.getSubChatMessagesPage({ id: "s2", limit: 3 })
    const afterHits = cacheModule.parsedTranscriptCache.stats()
    expect(afterHits.hits - before.hits).toBeGreaterThanOrEqual(1)
    parse.mockClear()
    await caller.getSubChatMessagesPage({ id: "s2", limit: 3 })
    const largeParsesWhileCached = parse.mock.calls.filter(([arg]) => typeof arg === "string" && arg.length > 1_000_000).length
    expect(largeParsesWhileCached).toBe(0)

    const next = [...base, text("fresh", "assistant", "new turn")]
    sqlite.prepare("UPDATE sub_chats SET messages = ?, message_revision = message_revision + 1 WHERE id = 's2'").run(JSON.stringify(next))
    const page = await caller.getSubChatMessagesPage({ id: "s2", limit: 3 })
    expect(page.total).toBe(32)
    expect(page.messages.at(-1).id).toBe("fresh")
    parse.mockRestore()
  })

  it("the native read of a huge row (env 0) answers exactly like the parser (env large), for every page flavour", async () => {
    const inputs = [
      { id: "s", compact: true }, { id: "s", compact: true, limit: 7, maxBytes: 4096 }, { id: "s", compact: true, before: 20, limit: 5 },
      { id: "s", maxBytes: 4096 }, { id: "s", limit: 5 }, { id: "s", before: 10, limit: 3 },
    ]
    for (const input of inputs) {
      vi.stubEnv("GORA_TRANSCRIPT_PARSE_CAP_BYTES", String(1e10))
      const parsed = await caller.getSubChatMessagesPage(input)
      vi.stubEnv("GORA_TRANSCRIPT_PARSE_CAP_BYTES", "0")
      const native = await caller.getSubChatMessagesPage(input)
      expect(native.messages.map((m: any) => m.id), JSON.stringify(input)).toEqual(parsed.messages.map((m: any) => m.id))
      expect({ ...native, messages: 0 }).toEqual({ ...parsed, messages: 0 })
      if (input.compact) expect(JSON.stringify(native.messages)).toBe(JSON.stringify(parsed.messages))
    }
    vi.unstubAllEnvs()
  })

  it("getSubChatToolPart slice mode reads a 20 MB tool output in slices, natively and parsed, with the same text", async () => {
    const readAll = async () => {
      let text = ""
      let offset = 0
      let revision: number | undefined
      for (let guard = 0; guard < 100; guard++) {
        const slice = await caller.getSubChatToolPart({ id: "s", messageIndex: 30, partIndex: 1, field: "output", offset, length: 1_000_000 })
        expect(slice.field).toBe("output")
        expect(slice.totalChars).toBe(20_000_000)
        revision ??= slice.revision
        text += slice.text
        if (slice.nextOffset === null) break
        offset = slice.nextOffset
      }
      return text
    }
    vi.stubEnv("GORA_TRANSCRIPT_PARSE_CAP_BYTES", "0")
    const native = await readAll()
    vi.stubEnv("GORA_TRANSCRIPT_PARSE_CAP_BYTES", String(1e10))
    const parsed = await readAll()
    vi.unstubAllEnvs()
    expect(native).toBe("y".repeat(20_000_000))
    expect(parsed).toBe(native)
    expect(await caller.getSubChatToolPart({ id: "s", messageIndex: 99, field: "message" })).toBeNull()
    await expect(caller.getSubChatToolPart({ id: "s", messageIndex: 0 })).rejects.toMatchObject({ code: "BAD_REQUEST" })
  }, 120_000)

  it("a 30 MB message through the route: the compact page stays under maxBytes and the part is fetchable", async () => {
    const sqlite = db.getSqlite()
    const big = [text("a", "user", "go"), { id: "huge", role: "assistant", parts: [{ type: "data-weird", data: "d".repeat(30_000_000) }, { type: "text", text: "tail" }] }]
    sqlite.prepare("INSERT INTO sub_chats (id, name, chat_id, messages, created_at, updated_at) VALUES ('s30', 's30', 'c', ?, 0, 0)").run(JSON.stringify(big))
    for (const cap of ["0", String(1e10)]) {
      vi.stubEnv("GORA_TRANSCRIPT_PARSE_CAP_BYTES", cap)
      const page = await caller.getSubChatMessagesPage({ id: "s30", compact: true, maxBytes: 8192 })
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(8192)
      const huge = page.messages.find((m: any) => m.id === "huge")
      expect(huge.parts[0].goraTruncated).toMatchObject({ field: "part", bytes: expect.any(Number) })
      const slice = await caller.getSubChatToolPart({ id: "s30", messageIndex: page.start + page.messages.indexOf(huge), partIndex: 0, field: "part", offset: 0, length: 100 })
      expect(slice.totalChars).toBeGreaterThan(30_000_000)
      expect(slice.text.startsWith('{"type":"data-weird"')).toBe(true)
    }
    vi.unstubAllEnvs()
  })

  it("the cache is size-capped", () => {
    const small = new cacheModule.ParsedTranscriptCache(2_000)
    const sqlite = db.getSqlite()
    for (const id of ["a", "b", "c"]) {
      sqlite.prepare("INSERT INTO sub_chats (id, name, chat_id, messages, created_at, updated_at) VALUES (?, ?, 'c', ?, 0, 0)").run(id, id, JSON.stringify([text("x", "user", "z".repeat(900))]))
      small.read(sqlite, id)
    }
    expect(small.stats().bytes).toBeLessThanOrEqual(2_000)
    expect(small.stats().entries).toBeLessThan(3)
  })

  it("chats.get with includeMessages:false never selects the transcript column", async () => {
    const sqlite = db.getSqlite()
    const statements: string[] = []
    const prepare = sqlite.prepare.bind(sqlite)
    const spy = vi.spyOn(sqlite, "prepare").mockImplementation(((sql: string) => {
      statements.push(sql)
      return prepare(sql)
    }) as typeof sqlite.prepare)
    const light = await caller.get({ id: "c", includeMessages: false })
    spy.mockRestore()
    expect(light.subChats.length).toBeGreaterThan(0)
    for (const subChat of light.subChats) expect(subChat.messages).toBe("[]")
    const subChatSelects = statements.filter((sql) => /from\s+"?sub_chats"?/i.test(sql))
    expect(subChatSelects.length).toBeGreaterThan(0)
    for (const sql of subChatSelects) expect(sql).not.toMatch(/"sub_chats"\."messages"/)
    const full = await caller.get({ id: "c" })
    expect(JSON.parse(full.subChats.find((s: any) => s.id === "s").messages).length).toBeGreaterThan(30)
  })

  it("saving a message moves its pasted picture into the asset store; the engines read the bytes back", async () => {
    const { appendSubChatMessages, replaceSubChatMessagesCas } = await import("../../workspace-intelligence/sub-chat-messages")
    const { readStoredImageBase64, base64Digest } = await import("../../chat-images")
    const base64 = Buffer.alloc(9000, 3).toString("base64")
    db.getDatabase().insert(db.subChats).values({ id: "img", name: "I", chatId: "c", messages: "[]", createdAt: now, updatedAt: now }).run()
    const sqlite = db.getSqlite()
    const message = { id: "u1", role: "user", parts: [{ type: "text", text: "look" }, { type: "data-image", data: { base64Data: base64, mediaType: "image/png", filename: "a.png" } }] }
    appendSubChatMessages(sqlite, { subChatId: "img", messages: [message] })
    const row = sqlite.prepare("SELECT messages FROM sub_chats WHERE id = 'img'").get() as { messages: string }
    expect(row.messages).not.toContain(base64.slice(0, 100))
    const stored = JSON.parse(row.messages)[0].parts[1].data
    expect(stored).toMatchObject({ mediaType: "image/png", filename: "a.png", digest: base64Digest(base64) })
    expect(readStoredImageBase64(stored)).toBe(base64)

    // The renderer saves its in-memory transcript (inline payload again): same asset, still small.
    const revision = (sqlite.prepare("SELECT message_revision AS r FROM sub_chats WHERE id = 'img'").get() as { r: number }).r
    replaceSubChatMessagesCas(sqlite, { subChatId: "img", expectedRevision: revision, messages: [message] })
    const again = JSON.parse((sqlite.prepare("SELECT messages FROM sub_chats WHERE id = 'img'").get() as { messages: string }).messages)[0].parts[1].data
    expect(again.assetId).toBe(stored.assetId)
    // The compact page keeps the asset id.
    const page = await caller.getSubChatMessagesPage({ id: "img", compact: true })
    expect(page.messages[0].parts[1].data.assetId).toBe(stored.assetId)
  })
})
