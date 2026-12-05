/**
 * Viewer detach / re-attach over the real `runs` router (server-runtime S13;
 * spec "Viewer reconnects"): a viewer that leaves mid-stream and comes back
 * with its cursor receives exactly the events it missed, in order, and the
 * run neither stops nor re-executes. `runs.latestForSubChat` tells a viewer
 * how the last turn ended once nothing is active. A fake engine replaces the
 * Claude adapter's run; no provider, no network. better-sqlite3 is built for
 * Electron's ABI, so run this file with Electron's Node:
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/main/lib/runs/__tests__/viewer-reattach.test.ts
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { UIMessageChunk } from "../../claude/types"
import type { RunEngineContext, RunOutcome, RunViewerEvent } from "../registry"

const availability = vi.hoisted(() => ({
  assertProviderAvailable: vi.fn(async (_provider: string) => {}),
  getProviderRuntimeSecrets: vi.fn(async () => ({ customModel: null })),
}))
vi.mock("../../provider-availability", () => ({
  assertProviderAvailable: availability.assertProviderAvailable,
  getProviderRuntimeSecrets: availability.getProviderRuntimeSecrets,
  ProviderUnavailableError: class ProviderUnavailableError extends Error {},
}))

type Db = typeof import("../../db")
type EngineModule = typeof import("../engine")
type RunsRouterModule = typeof import("../../trpc/routers/runs")
type TrpcModule = typeof import("../../trpc")
type RegistryModule = typeof import("../registry")
type Messages = typeof import("../../workspace-intelligence/sub-chat-messages")

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const until = async (predicate: () => boolean, label: string) => {
  for (let i = 0; i < 400; i += 1) {
    if (predicate()) return
    await tick()
  }
  throw new Error(`timed out waiting for ${label}`)
}

function gate() {
  let open!: () => void
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open, opened }
}

interface Viewer {
  events: RunViewerEvent[]
  seqs: () => number[]
  types: () => string[]
  snapshot: () => Extract<RunViewerEvent, { type: "snapshot" }> | undefined
  completed: boolean
  error: unknown
  unsubscribe(): void
}

describe.skipIf(!process.versions.electron)("runs.attach: detach mid-stream, re-attach with the cursor", () => {
  let profileRoot: string
  let db: Db
  let engine: EngineModule
  let runsRouter: RunsRouterModule
  let trpc: TrpcModule
  let registryModule: RegistryModule
  let messages: Messages
  const subChatId = "sub-chat-reattach"
  const chatId = "chat-reattach"
  const baseInput = {
    subChatId,
    chatId,
    prompt: "hello there",
    cwd: "/tmp/project",
    mode: "agent" as const,
  }

  const caller = () =>
    runsRouter.runsRouter.createCaller(trpc.createLocalRendererContext({ getWindow: () => null, windowId: 1 }))

  const attach = async (runId: string, afterSeq: number): Promise<Viewer> => {
    const observable = (await caller().attach({ runId, afterSeq })) as unknown as {
      subscribe(observer: { next(e: RunViewerEvent): void; error(e: unknown): void; complete(): void }): {
        unsubscribe(): void
      }
    }
    const viewer: Viewer = {
      events: [],
      seqs: () => viewer.events.flatMap((e) => (e.type === "event" ? [e.seq] : [])),
      types: () => viewer.events.flatMap((e) => (e.type === "event" ? [e.event.type] : [])),
      snapshot: () => viewer.events.find((e): e is Extract<RunViewerEvent, { type: "snapshot" }> => e.type === "snapshot"),
      completed: false,
      error: null,
      unsubscribe: () => {},
    }
    const sub = observable.subscribe({
      next: (event) => {
        viewer.events.push(event)
      },
      error: (error) => {
        viewer.error = error
      },
      complete: () => {
        viewer.completed = true
      },
    })
    viewer.unsubscribe = () => sub.unsubscribe()
    return viewer
  }

  const saveAssistant = (id: string, text: string) =>
    messages.appendSubChatMessages(db.getSqlite(), {
      subChatId,
      messages: [{ id, role: "assistant", parts: [{ type: "text", text }] }],
      streamId: null,
    })

  const transcript = () =>
    JSON.parse(
      (db.getSqlite().prepare("SELECT messages FROM sub_chats WHERE id = ?").get(subChatId) as { messages: string }).messages,
    ) as Array<{ id: string; role: string }>

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-runs-reattach-"))
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
    db = await import("../../db")
    db.initDatabase()
    registryModule = await import("../registry")
    messages = await import("../../workspace-intelligence/sub-chat-messages")
    trpc = await import("../../trpc")
    engine = await import("../engine")
    runsRouter = await import("../../trpc/routers/runs")

    const now = new Date()
    db.getDatabase().insert(db.projects).values({ id: "project-reattach", name: "P", path: "/tmp/project", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.chats).values({ id: chatId, name: "C", projectId: "project-reattach", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.subChats).values({ id: subChatId, name: "S", chatId, messages: "[]", createdAt: now, updatedAt: now }).run()
  })

  afterAll(() => {
    engine.setEngineRunForTests("claude-code", null)
    registryModule.setRunRegistry(null)
    db.closeDatabase()
    rmSync(profileRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    registryModule.setRunRegistry(new registryModule.RunRegistry({ log: () => {} }))
    db.getSqlite().prepare("UPDATE sub_chats SET messages = '[]', stream_id = NULL WHERE id = ?").run(subChatId)
    db.getSqlite().prepare("DELETE FROM run_events").run()
    db.getSqlite().prepare("DELETE FROM runs").run()
  })

  it("a viewer that detaches mid-stream and re-attaches with its cursor gets exactly the remaining events", async () => {
    const half = gate()
    const fake = vi.fn(async ({ run }: { run: RunEngineContext }): Promise<RunOutcome> => {
      run.sink.emit({ type: "start", messageId: "assistant-1" })
      run.sink.emit({ type: "start-step" })
      run.sink.emit({ type: "text-start", id: "t" })
      run.sink.emit({ type: "text-delta", id: "t", delta: "Hel" })
      // A non-delta chunk flushes the coalesced delta synchronously.
      run.sink.emit({ type: "tool-input-start", toolCallId: "call-1", toolName: "Read" })
      await half.opened
      run.sink.emit({ type: "tool-input-available", toolCallId: "call-1", toolName: "Read", input: { file: "a" } })
      run.sink.emit({ type: "tool-output-available", toolCallId: "call-1", output: "ok" })
      run.sink.emit({ type: "text-delta", id: "t", delta: "lo" })
      run.sink.emit({ type: "text-end", id: "t" })
      run.sink.emit({ type: "finish-step" })
      saveAssistant("assistant-1", "Hello")
      return { status: "completed", finishChunk: { type: "finish", messageMetadata: { sessionId: "s1" } } }
    })
    engine.setEngineRunForTests("claude-code", fake)

    const started = await caller().start({ provider: "claude-code", clientMessageId: "ui-msg-1", input: baseInput })
    expect(started).toMatchObject({ status: "accepted", lastSeq: 0, deduplicated: false })
    const first = await attach(started.runId, 0)
    await until(() => first.seqs().length === 5, "first half of the stream")
    expect(first.snapshot()?.run).toMatchObject({ id: started.runId, status: "running" })
    expect(first.seqs()).toEqual([1, 2, 3, 4, 5])
    expect(first.types()).toEqual(["start", "start-step", "text-start", "text-delta", "tool-input-start"])
    expect(await caller().listActive({ subChatId })).toEqual([expect.objectContaining({ id: started.runId, status: "running" })])

    // The window goes away (reload): only the viewer detaches.
    first.unsubscribe()
    const cursor = Math.max(...first.seqs())
    half.open()
    const finished = await registryModule.getRunRegistry().whenFinished(started.runId)
    expect(finished.status).toBe("completed")
    expect(fake).toHaveBeenCalledTimes(1)
    expect(first.seqs()).toEqual([1, 2, 3, 4, 5]) // nothing after it left
    expect(first.completed).toBe(false)

    // The window is back with its cursor: the rest, in order, then complete.
    const second = await attach(started.runId, cursor)
    expect(second.snapshot()?.run).toMatchObject({ id: started.runId, status: "completed", lastSeq: 11 })
    expect(second.seqs()).toEqual([6, 7, 8, 9, 10, 11])
    expect(second.types()).toEqual([
      "tool-input-available",
      "tool-output-available",
      "text-delta",
      "text-end",
      "finish-step",
      "finish",
    ])
    expect((second.events.at(-1) as { event: UIMessageChunk }).event).toEqual({
      type: "finish",
      messageMetadata: { sessionId: "s1" },
    })
    expect(second.completed).toBe(true)
    expect(second.error).toBeNull()
    expect(transcript().map((m) => m.id)).toEqual(["ui-msg-1", "assistant-1"])

    // A retry of the same message after the fact returns the same run, nothing executes again.
    const again = await caller().start({ provider: "claude-code", clientMessageId: "ui-msg-1", input: baseInput })
    expect(again).toMatchObject({ runId: started.runId, status: "completed", lastSeq: 11, deduplicated: true })
    expect(fake).toHaveBeenCalledTimes(1)
  })

  it("replays a long finished run in pages: the first page at once, the rest on later turns, in order, then complete", async () => {
    const fake = vi.fn(async ({ run }: { run: RunEngineContext }): Promise<RunOutcome> => {
      run.sink.emit({ type: "start", messageId: "assistant-1" })
      for (let i = 0; i < 600; i++) {
        run.sink.emit({ type: "start-step" })
        run.sink.emit({ type: "finish-step" })
      }
      saveAssistant("assistant-1", "done")
      return { status: "completed", finishChunk: { type: "finish" } }
    })
    engine.setEngineRunForTests("claude-code", fake)
    const started = await caller().start({ provider: "claude-code", clientMessageId: "ui-msg-long", input: baseInput })
    await registryModule.getRunRegistry().whenFinished(started.runId)

    const viewer = await attach(started.runId, 0)
    // Not the whole log inside attach: one page (500 rows) plus the snapshot.
    expect(viewer.completed).toBe(false)
    expect(viewer.seqs().length).toBe(500)
    await until(() => viewer.completed, "replay drained")
    const seqs = viewer.seqs()
    expect(seqs.length).toBe(1202)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
    expect(viewer.error).toBeNull()
  })

  it("re-attaching while the run is still live continues with live events only once", async () => {
    const g = gate()
    engine.setEngineRunForTests("claude-code", async ({ run }): Promise<RunOutcome> => {
      run.sink.emit({ type: "start" })
      run.sink.emit({ type: "start-step" })
      await g.opened
      run.sink.emit({ type: "finish-step" })
      saveAssistant("assistant-2", "done")
      return { status: "completed" }
    })
    const started = await caller().start({ provider: "claude-code", clientMessageId: "ui-msg-2", input: baseInput })
    const first = await attach(started.runId, 0)
    await until(() => first.seqs().length === 2, "two events")
    first.unsubscribe()

    // Same cursor, still live: the snapshot says running, no replay of 1..2.
    const second = await attach(started.runId, 2)
    expect(second.snapshot()?.run.status).toBe("running")
    expect(second.seqs()).toEqual([])
    g.open()
    await until(() => second.completed, "second viewer completion")
    expect(second.seqs()).toEqual([3, 4])
    expect(second.types()).toEqual(["finish-step", "finish"])

    // Two viewers at once see the same events; the late one from the beginning.
    const stale = await attach(started.runId, 0)
    expect(stale.seqs()).toEqual([1, 2, 3, 4])
    expect(stale.completed).toBe(true)
  })

  it("runs.latestForSubChat reports how the last turn ended, ignoring subagent children", async () => {
    expect(await caller().latestForSubChat({ subChatId })).toBeNull()

    engine.setEngineRunForTests("claude-code", async ({ run }): Promise<RunOutcome> => {
      run.sink.emit({ type: "start" })
      saveAssistant("assistant-3", "ok")
      return { status: "completed" }
    })
    const started = await caller().start({ provider: "claude-code", clientMessageId: "ui-msg-3", input: baseInput })
    await registryModule.getRunRegistry().whenFinished(started.runId)
    expect(await caller().latestForSubChat({ subChatId })).toMatchObject({ id: started.runId, status: "completed" })

    // A child run under the same sub-chat does not become "the last turn".
    const child = registryModule.getRunRegistry().start({
      clientMessageId: "child-1",
      subChatId,
      chatId,
      target: "subagent",
      provider: "claude-code",
      parentRunId: started.runId,
      input: {},
      userMessage: null,
      engine: async () => ({ status: "completed" }),
    })
    await registryModule.getRunRegistry().whenFinished(child.runId)
    expect(await caller().latestForSubChat({ subChatId })).toMatchObject({ id: started.runId })

    // An interrupted/uncertain outcome is what a reconnecting viewer reads.
    db.getSqlite()
      .prepare("UPDATE runs SET status = 'uncertain', uncertainty = ?, error_text = ? WHERE id = ?")
      .run("tool Bash (toolCallId=x) had no result before the runtime restarted", "Interrupted by runtime restart: …", started.runId)
    expect(await caller().latestForSubChat({ subChatId })).toMatchObject({
      id: started.runId,
      status: "uncertain",
      uncertainty: "tool Bash (toolCallId=x) had no result before the runtime restarted",
    })
  })
})
