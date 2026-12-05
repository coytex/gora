/**
 * Delete / keep out of the context / start over: transcript, provider sessions, remembered context, undo and the
 * refusal while a turn runs. Run with Electron's Node: npm test -- src/main/lib/chat-history
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { EngineTurn } from "../../runs/engine"
import type { RunOutcome } from "../../runs/registry"

vi.mock("../../provider-availability", () => ({
  assertProviderAvailable: async () => {},
  getProviderRuntimeSecrets: async () => ({ customModel: null, codexApiKey: undefined, openRouterApiKey: undefined, openRouterModel: undefined, cursorApiKey: "k" }),
  ProviderUnavailableError: class ProviderUnavailableError extends Error {},
}))

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const SESSION = "11111111-2222-4333-8444-555555555555"

const user = (id: string, text: string) => ({ id, role: "user", parts: [{ type: "text", text }], metadata: { provider: "claude-code" } })
const answer = (id: string, text: string, extra: Record<string, unknown> = {}) => ({
  id, role: "assistant", parts: [{ type: "text", text }],
  metadata: { provider: "claude-code", sessionId: SESSION, sdkMessageUuid: `sdk-${id}`, shouldResume: true, ...extra },
})

describe.skipIf(!process.versions.electron)("chat history", () => {
  let profileRoot: string
  let db: typeof import("../../db")
  let history: typeof import("../index")
  let note: typeof import("../note")
  let engine: typeof import("../../runs/engine")
  let registryModule: typeof import("../../runs/registry")
  let runsRouter: typeof import("../../trpc/routers/runs")
  let trpc: typeof import("../../trpc")
  let kvModule: typeof import("../../db/kv")
  const subChatId = "sub-hist"
  const chatId = "chat-hist"

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-chat-history-"))
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
    db = await import("../../db")
    db.initDatabase()
    registryModule = await import("../../runs/registry")
    engine = await import("../../runs/engine")
    history = await import("../index")
    note = await import("../note")
    trpc = await import("../../trpc")
    runsRouter = await import("../../trpc/routers/runs")
    kvModule = await import("../../db/kv")
    const now = new Date()
    db.getDatabase().insert(db.projects).values({ id: "project-hist", name: "P", path: "/tmp/project-hist", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.chats).values({ id: chatId, name: "C", projectId: "project-hist", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.subChats).values({ id: subChatId, name: "S", chatId, messages: "[]", createdAt: now, updatedAt: now }).run()
  })
  afterAll(() => {
    engine.setEngineRunForTests("codex", null)
    registryModule.setRunRegistry(null)
    db.closeDatabase()
    rmSync(profileRoot, { recursive: true, force: true })
  })

  const sqlite = () => db.getSqlite()
  const stored = (): any[] => JSON.parse((sqlite().prepare("SELECT messages FROM sub_chats WHERE id = ?").get(subChatId) as { messages: string }).messages)
  const timers: Array<() => void> = []
  const closed: string[] = []
  const deps = (extra: Record<string, unknown> = {}) => ({
    isBusy: () => false,
    closeProvider: (id: string) => { closed.push(id) },
    setTimer: (run: () => void) => { timers.push(run) },
    ...extra,
  })

  beforeEach(() => {
    registryModule.setRunRegistry(new registryModule.RunRegistry({ log: () => {} }))
    timers.length = 0
    closed.length = 0
    sqlite().prepare("DELETE FROM runs").run()
    sqlite().prepare("DELETE FROM hub_runtime").run()
    const messages = [user("u1", "first secret question"), answer("a1", "first answer"), user("u2", "second question"), answer("a2", "second answer"), user("u3", "third question"), answer("a3", "third answer")]
    sqlite().prepare("UPDATE sub_chats SET messages = ?, message_revision = 0, session_id = ?, stream_id = NULL WHERE id = ?").run(JSON.stringify(messages), SESSION, subChatId)
  })

  it("deletes one message, drops every resume anchor, closes the live agent and clears what the session was told", async () => {
    sqlite().prepare("INSERT INTO runs (id, client_message_id, request_hash, sub_chat_id, chat_id, target, provider, status, owner_epoch, input_json, provider_session_id, accepted_at, created_at, updated_at) VALUES ('r1', 'u3', 'h', ?, ?, 'chat', 'kimi', 'completed', 1, '{}', 'kimi-session', 1, 1, 1)").run(subChatId, chatId)
    kvModule.kv.setJson(`acp_turn_context:${subChatId}`, { sessionId: "kimi-session", hash: "h", at: 1 })
    kvModule.kv.setJson(`hub_acp_turn:${subChatId}`, { sessionId: "kimi-session" })
    const copies = join(profileRoot, "claude-sessions", subChatId, "pasted")
    mkdirSync(copies, { recursive: true })
    writeFileSync(join(copies, "chat-history-abc123.md"), "first secret question")
    writeFileSync(join(copies, "keep-me.md"), "owner file")
    const cliDir = join(profileRoot, "claude-sessions", subChatId, "projects", "-tmp-project-hist")
    mkdirSync(cliDir, { recursive: true })
    writeFileSync(join(cliDir, `${SESSION}.jsonl`), "{}")

    const result = await history.deleteMessages({ subChatId, messageIds: ["u1"], scope: "message" }, deps())

    expect(result.removedIds).toEqual(["u1"])
    expect(stored().map((m) => m.id)).toEqual(["a1", "u2", "a2", "u3", "a3"])
    for (const message of stored()) {
      expect(message.metadata.sessionId).toBeUndefined()
      expect(message.metadata.shouldResume).toBeUndefined()
    }
    expect(stored()[0].metadata.sdkMessageUuid).toBe("sdk-a1")
    expect((sqlite().prepare("SELECT session_id FROM sub_chats WHERE id = ?").get(subChatId) as any).session_id).toBeNull()
    expect((sqlite().prepare("SELECT provider_session_id FROM runs WHERE id = 'r1'").get() as any).provider_session_id).toBeNull()
    expect(closed).toEqual([subChatId])
    expect(kvModule.kv.get(`acp_turn_context:${subChatId}`)).toBeNull()
    expect(kvModule.kv.get(`hub_acp_turn:${subChatId}`)).toBeNull()
    expect(existsSync(join(copies, "chat-history-abc123.md"))).toBe(false)
    expect(existsSync(join(copies, "keep-me.md"))).toBe(true)
    expect(existsSync(join(cliDir, `${SESSION}.jsonl`))).toBe(false)
    expect(result.updated.map((u) => u.id)).toEqual(["a1", "a2", "a3"])
    expect(note.readHistoryNote(subChatId)).toContain("removed some earlier messages")
  })

  it("«pair» takes the whole turn, whichever side was named", async () => {
    const result = await history.deleteMessages({ subChatId, messageIds: ["a2"], scope: "pair" }, deps())
    expect(result.removedIds).toEqual(["u2", "a2"])
    expect(stored().map((m) => m.id)).toEqual(["u1", "a1", "u3", "a3"])
    const again = await history.deleteMessages({ subChatId, messageIds: ["u1"], scope: "pair" }, deps())
    expect(again.removedIds).toEqual(["u1", "a1"])
  })

  it("refuses a message that is not in the chat", async () => {
    await expect(history.deleteMessages({ subChatId, messageIds: ["nope"], scope: "message" }, deps())).rejects.toMatchObject({ code: "EMPTY" })
    await expect(history.deleteMessages({ subChatId: "no-such", messageIds: ["u1"], scope: "message" }, deps())).rejects.toMatchObject({ code: "NOT_FOUND" })
  })

  it("keeps an excluded message in the transcript, marked, and puts it back", async () => {
    const out = await history.setMessagesInContext({ subChatId, messageIds: ["u1", "a1"], inContext: false }, deps())
    expect(stored().map((m) => m.id)).toHaveLength(6)
    expect(stored().filter((m) => m.metadata.contextExcluded === true).map((m) => m.id)).toEqual(["u1", "a1"])
    expect(out.updated.map((u) => u.id).sort()).toEqual(["a1", "a2", "a3", "u1"].sort())
    expect(closed).toEqual([subChatId])
    await history.setMessagesInContext({ subChatId, messageIds: ["u1", "a1"], inContext: true }, deps())
    expect(stored().some((m) => m.metadata.contextExcluded)).toBe(false)
    await expect(history.setMessagesInContext({ subChatId, messageIds: ["u1"], inContext: true }, deps())).rejects.toMatchObject({ code: "EMPTY" })
  })

  it("«start over» marks everything, «delete» empties the chat, both can be undone", async () => {
    const restart = await history.clearChat({ subChatId, mode: "restart" }, deps())
    expect(stored()).toHaveLength(6)
    expect(stored().every((m) => m.metadata.contextExcluded === true)).toBe(true)
    expect(note.readHistoryNote(subChatId)).toContain("started this chat over")
    await expect(history.clearChat({ subChatId, mode: "restart" }, deps())).rejects.toMatchObject({ code: "EMPTY" })
    await history.undoChange({ token: restart.undo!.token }, deps())
    expect(stored().some((m) => m.metadata.contextExcluded)).toBe(false)
    expect(note.readHistoryNote(subChatId)).toBeNull()

    const wipe = await history.clearChat({ subChatId, mode: "delete" }, deps())
    expect(stored()).toEqual([])
    expect(wipe.removedIds).toHaveLength(6)
    const back = await history.undoChange({ token: wipe.undo!.token }, deps())
    expect(stored().map((m) => m.id)).toEqual(["u1", "a1", "u2", "a2", "u3", "a3"])
    expect(back.restored).toHaveLength(6)
  })

  it("undo puts a deleted turn back where it was, once, and only inside its window", async () => {
    let clock = 1_000_000
    const timed = deps({ now: () => clock })
    const out = await history.deleteMessages({ subChatId, messageIds: ["u2"], scope: "pair" }, timed)
    expect(stored().map((m) => m.id)).toEqual(["u1", "a1", "u3", "a3"])
    expect(out.undo!.expiresAt).toBe(clock + history.UNDO_MS)
    await history.undoChange({ token: out.undo!.token }, timed)
    expect(stored().map((m) => m.id)).toEqual(["u1", "a1", "u2", "a2", "u3", "a3"])
    await expect(history.undoChange({ token: out.undo!.token }, timed)).rejects.toMatchObject({ code: "EXPIRED" })

    const late = await history.deleteMessages({ subChatId, messageIds: ["u3"], scope: "pair" }, timed)
    clock += history.UNDO_MS + 5_000
    await expect(history.undoChange({ token: late.undo!.token }, timed)).rejects.toMatchObject({ code: "EXPIRED" })
    expect(stored().map((m) => m.id)).toEqual(["u1", "a1", "u2", "a2"])
  })

  it("purges the undo copy after the window", async () => {
    const out = await history.deleteMessages({ subChatId, messageIds: ["u1"], scope: "message" }, deps())
    expect(kvModule.kv.get(`chat_history_undo:${out.undo!.token}`)).not.toBeNull()
    expect(timers).toHaveLength(1)
    timers[0]!()
    expect(kvModule.kv.get(`chat_history_undo:${out.undo!.token}`)).toBeNull()
  })

  it("is refused while a turn runs, and leaves the transcript alone", async () => {
    await expect(history.deleteMessages({ subChatId, messageIds: ["u1"], scope: "message" }, deps({ isBusy: () => true }))).rejects.toMatchObject({ code: "BUSY" })
    await expect(history.setMessagesInContext({ subChatId, messageIds: ["u1"], inContext: false }, deps({ isBusy: () => true }))).rejects.toMatchObject({ code: "BUSY" })
    await expect(history.clearChat({ subChatId, mode: "delete" }, deps({ isBusy: () => true }))).rejects.toMatchObject({ code: "BUSY" })
    expect(stored()).toHaveLength(6)
    expect(closed).toEqual([])
  })

  it("is refused while a real run of the chat streams (registry), allowed once it ends", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    engine.setEngineRunForTests("codex", async (): Promise<RunOutcome> => { await gate; return { status: "completed" } as RunOutcome })
    const ctx = trpc.createLocalRendererContext({ getWindow: () => null, windowId: 1 })
    const caller = runsRouter.runsRouter.createCaller(ctx)
    const started = await caller.start({ provider: "codex", clientMessageId: "ui-busy", input: { subChatId, chatId, runId: "run-busy", prompt: "go", cwd: "/tmp/project-hist", mode: "agent" } } as never)
    await tick()
    await expect(history.deleteMessages({ subChatId, messageIds: ["u1"], scope: "message" }, { closeProvider: () => {}, setTimer: () => {} })).rejects.toMatchObject({ code: "BUSY" })
    release()
    for (let i = 0; i < 400; i += 1) {
      const row = sqlite().prepare("SELECT status FROM runs WHERE id = ?").get(started.runId) as { status: string } | undefined
      if (row && row.status === "completed") break
      await tick()
    }
    await history.deleteMessages({ subChatId, messageIds: ["u1"], scope: "message" }, { closeProvider: () => {}, setTimer: () => {} })
    expect(stored().some((m) => m.id === "u1")).toBe(false)
  })

  it("the next turn sees only what is left in the context, and the note until its answer is saved", async () => {
    await history.setMessagesInContext({ subChatId, messageIds: ["u1", "a1"], inContext: false }, deps())
    await history.deleteMessages({ subChatId, messageIds: ["u2"], scope: "pair" }, deps())
    const seen: Array<{ history: string[]; noteBefore: string | null; noteAfter: string | null; session: string | null }> = []
    engine.setEngineRunForTests("codex", async (turn: EngineTurn<any, any>): Promise<RunOutcome> => {
      const view = turn.transcript()
      const noteBefore = view.historyNote
      await turn.saveAssistantMessage({ id: "reply-new", role: "assistant", parts: [{ type: "text", text: "ok" }] } as never, { successful: true } as never)
      seen.push({ history: view.history.map((m: any) => m.id), noteBefore, noteAfter: turn.transcript().historyNote, session: view.sessionId })
      return { status: "completed" } as RunOutcome
    })
    const ctx = trpc.createLocalRendererContext({ getWindow: () => null, windowId: 1 })
    const caller = runsRouter.runsRouter.createCaller(ctx)
    const started = await caller.start({ provider: "codex", clientMessageId: "ui-next", input: { subChatId, chatId, runId: "run-next", prompt: "next", cwd: "/tmp/project-hist", mode: "agent" } } as never)
    for (let i = 0; i < 400; i += 1) {
      const row = sqlite().prepare("SELECT status FROM runs WHERE id = ?").get(started.runId) as { status: string } | undefined
      if (row && row.status === "completed") break
      await tick()
    }
    expect(seen).toHaveLength(1)
    expect(seen[0]!.history).toEqual(["u3", "a3"])
    expect(seen[0]!.session).toBeNull()
    expect(seen[0]!.noteBefore).toContain("removed some earlier messages")
    expect(seen[0]!.noteAfter).toBeNull()
  })
})
