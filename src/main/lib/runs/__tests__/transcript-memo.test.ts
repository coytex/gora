/**
 * One turn parses the transcript once (EngineTurn.transcript is memoized), and a save drops the memo.
 * Fake engine through the shared pipeline's test seam; run with Electron's Node: npm test -- <path>
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { EngineTurn } from "../engine"
import type { RunOutcome } from "../registry"

vi.mock("../../provider-availability", () => ({
  assertProviderAvailable: async () => {},
  getProviderRuntimeSecrets: async () => ({ customModel: null, codexApiKey: undefined, openRouterApiKey: undefined, openRouterModel: undefined, cursorApiKey: "k" }),
  ProviderUnavailableError: class ProviderUnavailableError extends Error {},
}))

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe.skipIf(!process.versions.electron)("turn.transcript memo and resend check", () => {
  let profileRoot: string
  let db: typeof import("../../db")
  let engine: typeof import("../engine")
  let registryModule: typeof import("../registry")
  let runsRouter: typeof import("../../trpc/routers/runs")
  let trpc: typeof import("../../trpc")
  let messages: typeof import("../../workspace-intelligence/sub-chat-messages")
  const subChatId = "sub-memo"
  const chatId = "chat-memo"

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-runs-memo-"))
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
    db = await import("../../db")
    db.initDatabase()
    registryModule = await import("../registry")
    engine = await import("../engine")
    messages = await import("../../workspace-intelligence/sub-chat-messages")
    trpc = await import("../../trpc")
    runsRouter = await import("../../trpc/routers/runs")
    const now = new Date()
    db.getDatabase().insert(db.projects).values({ id: "project-memo", name: "P", path: "/tmp/project-memo", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.chats).values({ id: chatId, name: "C", projectId: "project-memo", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.subChats).values({ id: subChatId, name: "S", chatId, messages: "[]", createdAt: now, updatedAt: now }).run()
  })
  afterAll(() => {
    engine.setEngineRunForTests("codex", null)
    registryModule.setRunRegistry(null)
    db.closeDatabase()
    rmSync(profileRoot, { recursive: true, force: true })
  })
  beforeEach(() => {
    registryModule.setRunRegistry(new registryModule.RunRegistry({ log: () => {} }))
    db.getSqlite().prepare("UPDATE sub_chats SET messages = '[]', stream_id = NULL WHERE id = ?").run(subChatId)
    db.getSqlite().prepare("DELETE FROM runs").run()
  })

  const start = async (runId: string, prompt: string) => {
    const ctx = trpc.createLocalRendererContext({ getWindow: () => null, windowId: 1 })
    const caller = runsRouter.runsRouter.createCaller(ctx)
    const input = { subChatId, chatId, runId, prompt, cwd: "/tmp/project-memo", mode: "agent" as const }
    const started = await caller.start({ provider: "codex", clientMessageId: `ui-${runId}`, input } as never)
    return started
  }
  const settle = async (runId: string) => {
    for (let i = 0; i < 400; i += 1) {
      const row = db.getSqlite().prepare("SELECT status FROM runs WHERE id = ?").get(runId) as { status: string } | undefined
      if (row && !["accepted", "running", "queued", "starting"].includes(row.status)) return row.status
      await tick()
    }
    throw new Error("run did not settle")
  }

  it("returns the same parsed transcript within a turn and a fresh one after the turn saves", async () => {
    messages.appendSubChatMessages(db.getSqlite(), { subChatId, messages: [{ id: "old-u", role: "user", parts: [{ type: "text", text: "earlier" }] }] })
    const seen: Array<{ first: unknown; second: unknown; history: unknown; again: unknown; afterSave: unknown; afterSaveCount: number }> = []
    engine.setEngineRunForTests("codex", async (turn: EngineTurn<any, any>): Promise<RunOutcome> => {
      const first = turn.transcript()
      const second = turn.transcript()
      const again = turn.transcript().history
      await turn.saveAssistantMessage({ id: "reply-1", role: "assistant", parts: [{ type: "text", text: "hello" }] } as never, { successful: true } as never)
      const afterSave = turn.transcript()
      seen.push({ first, second, history: first.history, again, afterSave, afterSaveCount: afterSave.messages.length })
      return { status: "completed" } as RunOutcome
    })
    const started = await start("run-memo-1", "next question")
    expect(await settle(started.runId)).toBe("completed")
    expect(seen).toHaveLength(1)
    expect(seen[0]!.second).toBe(seen[0]!.first)
    expect(seen[0]!.again).toBe(seen[0]!.history)
    expect(seen[0]!.afterSave).not.toBe(seen[0]!.first)
    expect(seen[0]!.afterSaveCount).toBe(3)
    const stored = JSON.parse((db.getSqlite().prepare("SELECT messages FROM sub_chats WHERE id = ?").get(subChatId) as { messages: string }).messages)
    expect(stored.map((m: any) => m.id)).toEqual(["old-u", expect.any(String), "reply-1"])
  })
})
