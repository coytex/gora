import Database from "better-sqlite3"
import { readFileSync } from "node:fs"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ db: null as any, publish: vi.fn() }))
vi.mock("../../db", () => ({ getSqlite: () => state.db, isDatabaseOpen: () => true }))
vi.mock("../../../runtime", () => ({ getRuntime: () => ({ host: { kind: "node" }, events: { publish: state.publish } }) }))
import { RunRegistry } from "../registry"

describe.skipIf(!process.versions.electron)("durable task status notifications", () => {
  beforeEach(() => {
    state.db = new Database(":memory:")
    state.db.exec("CREATE TABLE sub_chats(id TEXT PRIMARY KEY, messages TEXT, stream_id TEXT, message_revision INTEGER DEFAULT 0)")
    state.db.exec(readFileSync("drizzle/0039_durable_runs.sql", "utf8"))
    state.db.exec(readFileSync("drizzle/0040_run_lineage.sql", "utf8"))
    state.db.exec(readFileSync("drizzle/0044_run_resolved_model.sql", "utf8"))
    state.db.prepare("INSERT INTO sub_chats(id,messages) VALUES (?,?)").run("sub", "[]")
    state.publish.mockReset()
  })
  afterEach(() => state.db.close())

  it("publishes committed root/child status metadata without copying prompts or output", async () => {
    const registry = new RunRegistry({ sqlite: () => state.db, isDatabaseOpen: () => true, ownerEpoch: () => 1, log: () => {} })
    for (const target of ["workspace", "subagent"] as const) {
      let done!: () => void
      const gate = new Promise<void>(resolve => { done = resolve })
      const started = registry.start({ clientMessageId: `message-${target}`, chatId: "task-chat", subChatId: "sub", provider: "codex", target, parentRunId: target === "subagent" ? "parent" : null,
        input: { prompt: "PRIVATE_SENTINEL" }, userMessage: null,
        engine: async () => { await gate; return { status: "completed" } } })
      await Promise.resolve()
      expect(state.publish).toHaveBeenCalledWith("runs:changed", expect.objectContaining({ runId: started.runId, status: "running", target }))
      done()
      await registry.whenFinished(started.runId)
      expect(state.publish).toHaveBeenCalledWith("runs:changed", expect.objectContaining({ runId: started.runId, status: "completed", target }))
    }
    expect(JSON.stringify(state.publish.mock.calls)).not.toContain("PRIVATE_SENTINEL")
    expect(state.publish.mock.calls.every(call => Object.keys(call[1]).sort().join(",") === "at,chatId,runId,status,subChatId,target")).toBe(true)
  })
  it("a broken viewer does not fail a successful run", async () => {
    state.publish.mockImplementation(() => { throw new Error("viewer gone") })
    const registry = new RunRegistry({ sqlite: () => state.db, isDatabaseOpen: () => true, ownerEpoch: () => 1, log: () => {} })
    const run = registry.start({ clientMessageId: "message", chatId: "task-chat", subChatId: "sub", provider: "codex", target: "workspace", input: {}, userMessage: null, engine: async () => ({ status: "completed" }) })
    expect((await registry.whenFinished(run.runId)).status).toBe("completed")
    expect(state.db.prepare("SELECT status FROM runs WHERE id=?").get(run.runId)).toEqual({ status: "completed" })
  })
  it("does not publish a status that failed to commit", async () => {
    state.db.exec("CREATE TRIGGER reject_status BEFORE UPDATE OF status ON runs BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END")
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      const registry = new RunRegistry({ sqlite: () => state.db, isDatabaseOpen: () => true, ownerEpoch: () => 1, log: () => {} })
      const run = registry.start({ clientMessageId: "message", chatId: "task-chat", subChatId: "sub", provider: "codex", target: "workspace", input: {}, userMessage: null, engine: async () => ({ status: "completed" }) })
      await registry.whenFinished(run.runId)
      // Acceptance committed before the fixture rejected later status writes.
      // It remains a valid event; neither running nor terminal state committed.
      expect(state.publish.mock.calls.map(call => call[1].status)).toEqual(["accepted"])
      expect(state.db.prepare("SELECT status FROM runs WHERE id=?").get(run.runId)).toEqual({ status: "accepted" })
    } finally { warning.mockRestore() }
  })
})
