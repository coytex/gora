/**
 * Transcript writes keep tool output small and do not parse the transcript for a plain append.
 * Run with Electron's Node (better-sqlite3 ABI): npm test -- <path>
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { appendSubChatMessages, replaceSubChatMessagesCas, SubChatMessageRevisionConflictError } from "../sub-chat-messages"
import { createWorkspaceIntelligenceTestDatabase, seedWorkspace } from "./test-database"

const KB = 1024
const assistant = (id: string, parts: unknown[]) => ({ id, role: "assistant", parts })
const readPart = (id: string, text: string) => ({ type: "tool-Read", toolCallId: id, input: {}, state: "output-available", output: text })

describe.skipIf(!process.versions.electron)("transcript writes", () => {
  let sqlite: ReturnType<typeof createWorkspaceIntelligenceTestDatabase>
  let profileRoot: string

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-append-cap-"))
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
  })
  afterAll(() => rmSync(profileRoot, { recursive: true, force: true }))
  beforeEach(() => {
    sqlite = createWorkspaceIntelligenceTestDatabase()
    seedWorkspace(sqlite, "ws", "sub")
  })
  afterEach(() => sqlite.close())

  const stored = () => JSON.parse((sqlite.prepare("SELECT messages FROM sub_chats WHERE id = 'sub'").get() as { messages: string }).messages) as any[]

  it("appendSubChatMessages cuts a huge tool output and spills the full text to the data dir", () => {
    const full = "q".repeat(400 * KB)
    appendSubChatMessages(sqlite, { subChatId: "sub", messages: [assistant("a1", [{ type: "text", text: "done" }, readPart("toolu_big", full)])] })
    const [message] = stored()
    expect(message.parts[0]).toEqual({ type: "text", text: "done" })
    expect(message.parts[1].truncated).toBe(true)
    expect(message.parts[1].fullBytes).toBe(400 * KB)
    expect(Buffer.byteLength(JSON.stringify(message))).toBeLessThan(60 * KB)
    const file = join(profileRoot, "data", "tool-output", "sub", "toolu_big.txt")
    expect(existsSync(file) ? readFileSync(file, "utf8") : null).toBe(full)
  })

  it("replaceSubChatMessagesCas cuts too", () => {
    appendSubChatMessages(sqlite, { subChatId: "sub", messages: [{ id: "u", role: "user", parts: [] }] })
    replaceSubChatMessagesCas(sqlite, {
      subChatId: "sub",
      expectedRevision: 1,
      messages: [{ id: "u", role: "user", parts: [] }, assistant("a2", [readPart("toolu_r", "w".repeat(200 * KB))])],
    })
    expect(stored()[1].parts[0].truncated).toBe(true)
  })

  describe("returnMessages: false", () => {
    it("adds one message inside SQLite, in order, with the next revision", () => {
      appendSubChatMessages(sqlite, { subChatId: "sub", messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "a" }] }] })
      const result = appendSubChatMessages(sqlite, {
        subChatId: "sub",
        messages: [assistant("a1", [{ type: "text", text: "b" }])],
        returnMessages: false,
      })
      expect(result.appended).toBe(1)
      expect(result.revision).toBe(2)
      expect(result.messages).toEqual([])
      expect(stored().map((m) => m.id)).toEqual(["u1", "a1"])
      expect(stored()[1].metadata.createdAt).toEqual(expect.any(Number))
      expect(stored()[1].parts).toEqual([{ type: "text", text: "b" }])
    })

    it("a message id that is already there is not added twice", () => {
      appendSubChatMessages(sqlite, { subChatId: "sub", messages: [assistant("a1", [{ type: "text", text: "b" }])] })
      const again = appendSubChatMessages(sqlite, { subChatId: "sub", messages: [assistant("a1", [{ type: "text", text: "b" }])], returnMessages: false })
      expect(again.appended).toBe(0)
      expect(stored()).toHaveLength(1)
    })

    it("keeps unicode and nested content intact", () => {
      const parts = [{ type: "text", text: "Привет   \"quoted\" \\ 😀" }, { type: "tool-Bash", toolCallId: "t", input: { command: "ls" }, state: "output-available", output: { stdout: "a\nb", n: 1.5 } }]
      appendSubChatMessages(sqlite, { subChatId: "sub", messages: [assistant("a1", parts)], returnMessages: false })
      expect(stored()[0].parts).toEqual(parts)
    })

    it("falls back to the full path for a message without an id", () => {
      const result = appendSubChatMessages(sqlite, { subChatId: "sub", messages: [{ role: "user", parts: [{ type: "text", text: "x" }] }], returnMessages: false })
      expect(result.appended).toBe(1)
      expect(result.messages).toHaveLength(1)
    })
  })

  describe("no lost or doubled message, no invalid transcript", () => {
    const revision = () => (sqlite.prepare("SELECT message_revision AS r FROM sub_chats WHERE id = 'sub'").get() as { r: number }).r
    const raw = () => (sqlite.prepare("SELECT messages FROM sub_chats WHERE id = 'sub'").get() as { messages: string }).messages

    it("two runs appending to one sub-chat, fast and full path mixed, keep every message once and in order", () => {
      const a = (id: string) => ({ id, role: "assistant", parts: [{ type: "text", text: id }] })
      appendSubChatMessages(sqlite, { subChatId: "sub", messages: [a("m1")], returnMessages: false })
      appendSubChatMessages(sqlite, { subChatId: "sub", messages: [a("m2")] })
      appendSubChatMessages(sqlite, { subChatId: "sub", messages: [a("m3")], returnMessages: false })
      // run B replays what run A already wrote (a retry), plus its own message, through the full path
      const replay = appendSubChatMessages(sqlite, { subChatId: "sub", messages: [a("m2"), a("m4")] })
      expect(replay.appended).toBe(1)
      // and the fast path meets an id the full path wrote
      expect(appendSubChatMessages(sqlite, { subChatId: "sub", messages: [a("m4")], returnMessages: false }).appended).toBe(0)
      expect(stored().map((m) => m.id)).toEqual(["m1", "m2", "m3", "m4"])
      // a duplicate still bumps the revision once through the full path (unchanged behaviour)
      expect(revision()).toBe(5)
    })

    it("a stale full replace is refused and changes nothing", () => {
      appendSubChatMessages(sqlite, { subChatId: "sub", messages: [{ id: "u1", role: "user", parts: [] }] })
      const seen = revision()
      appendSubChatMessages(sqlite, { subChatId: "sub", messages: [{ id: "a1", role: "assistant", parts: [{ type: "text", text: "late" }] }], returnMessages: false })
      expect(() => replaceSubChatMessagesCas(sqlite, { subChatId: "sub", expectedRevision: seen, messages: [{ id: "u1", role: "user", parts: [] }] })).toThrow(SubChatMessageRevisionConflictError)
      expect(stored().map((m) => m.id)).toEqual(["u1", "a1"])
    })

    it("the fast path bumps the revision exactly once per message", () => {
      const before = revision()
      appendSubChatMessages(sqlite, { subChatId: "sub", messages: [{ id: "x1", role: "assistant", parts: [{ type: "text", text: "1" }] }], returnMessages: false })
      appendSubChatMessages(sqlite, { subChatId: "sub", messages: [{ id: "x2", role: "assistant", parts: [{ type: "text", text: "2" }] }], returnMessages: false })
      expect(revision()).toBe(before + 2)
    })

    it("text that is awkward in JSON survives the fast path as the same valid JSON", () => {
      const awkward = "lone \ud83d high, \u2028 \u2029 separators, nul \u0000 byte, \\ \" quotes, 😀 пример"
      const message = { id: "w1", role: "assistant", parts: [{ type: "text", text: awkward }, { type: "tool-Bash", toolCallId: "t", input: { n: 12345678901234567890, f: 0.1, big: 1e300, neg0: -0, nothing: null, list: [] }, output: { a: [1, { b: "" }] } }] }
      appendSubChatMessages(sqlite, { subChatId: "sub", messages: [message], returnMessages: false })
      expect(JSON.parse(raw())[0].parts).toEqual(JSON.parse(JSON.stringify(message)).parts)
      expect((sqlite.prepare("SELECT json_valid(messages) AS v, json_type(messages) AS t FROM sub_chats WHERE id = 'sub'").get() as any)).toEqual({ v: 1, t: "array" })
    })

    it("an unreadable or non-array transcript is never written to by the fast path", () => {
      for (const bad of ['{"id":"z"}', '[{"id":', "null", '"text"']) {
        sqlite.prepare("UPDATE sub_chats SET messages = ? WHERE id = 'sub'").run(bad)
        const before = revision()
        expect(() => appendSubChatMessages(sqlite, { subChatId: "sub", messages: [{ id: "n1", role: "user", parts: [] }], returnMessages: false })).toThrow()
        expect(raw()).toBe(bad)
        expect(revision()).toBe(before)
      }
    })
  })

  it("the last message of a transcript is read with json_extract (what the registry does)", () => {
    const query = sqlite.prepare(
      `SELECT CASE WHEN json_valid(messages) = 1 AND json_type(messages) = 'array' THEN json_extract(messages, '$[#-1]') END AS last
       FROM sub_chats WHERE id = ?`,
    )
    expect((query.get("sub") as any).last).toBeNull()
    appendSubChatMessages(sqlite, { subChatId: "sub", messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "один" }] }, { id: "u2", role: "user", parts: [{ type: "text", text: "два" }] }] })
    const last = JSON.parse((query.get("sub") as any).last)
    expect(last.id).toBe("u2")
    expect(last.parts[0].text).toBe("два")
    sqlite.prepare("UPDATE sub_chats SET messages = '[{\"id\":' WHERE id = 'sub'").run()
    expect((query.get("sub") as any).last).toBeNull()
  })
})
