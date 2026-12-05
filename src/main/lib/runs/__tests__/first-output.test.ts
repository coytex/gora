/**
 * The first-output watchdog (lib/runs/first-output.ts + RunRegistry): a run whose engine emits no stream
 * event at all is failed after a short time, with a message in the chat, the engine's own cancel path and
 * the transcript hook; a slow but alive stream is left alone. Real profile database, fake engines, short
 * real timeouts. Run with Electron's Node (npm test).
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { UIMessageChunk } from "../../claude/types"
import type { RunEngineContext, RunOutcome, RunRegistry, StartRunSpec } from "../registry"
import {
  engineDisplayName,
  FIRST_OUTPUT_TIMEOUT_CLOUD_MS,
  FIRST_OUTPUT_TIMEOUT_LOCAL_MS,
  firstOutputTimeoutFor,
  firstOutputTimeoutMessage,
  lastLogLine,
} from "../first-output"

type Db = typeof import("../../db")
type RegistryModule = typeof import("../registry")

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const LABEL = "LFM2.5 8B (сервер, Qwen Code)"
const CUSTOM = "acp:lfm2-5-8b-qwen-code"

describe("first-output limits and message", () => {
  afterEach(() => { delete process.env.GORA_RUN_FIRST_OUTPUT_TIMEOUT_MS })

  it("grows the local limit with the prompt (CPU prompt processing), caps it, and keeps the flat default without a hint", () => {
    expect(firstOutputTimeoutFor(CUSTOM, { promptChars: 100 })).toBeGreaterThanOrEqual(300_000)
    const big = firstOutputTimeoutFor(CUSTOM, { promptChars: 16_000 * 4 })
    expect(big).toBeGreaterThan(5 * 60_000 - 1)
    expect(big).toBeLessThanOrEqual(20 * 60_000)
    expect(firstOutputTimeoutFor(CUSTOM, { promptChars: 10_000_000 })).toBe(20 * 60_000)
    expect(firstOutputTimeoutFor(CUSTOM)).toBe(120_000)
    process.env.GORA_RUN_FIRST_OUTPUT_TIMEOUT_MS = "7000"
    expect(firstOutputTimeoutFor(CUSTOM, { promptChars: 10_000_000 })).toBe(7_000)
  })
  it("lifts the OpenCode limit only for long prompts, within 15 minutes; other cloud engines stay flat", () => {
    expect(firstOutputTimeoutFor("opencode", { promptChars: 200 })).toBeGreaterThanOrEqual(8 * 60_000)
    expect(firstOutputTimeoutFor("opencode", { promptChars: 400_000 })).toBeGreaterThan(8 * 60_000)
    expect(firstOutputTimeoutFor("opencode")).toBe(300_000)
    expect(firstOutputTimeoutFor("opencode", { promptChars: 100_000_000 })).toBe(15 * 60_000)
    expect(firstOutputTimeoutFor("codex", { promptChars: 400_000 })).toBe(300_000)
  })

  it("is 120 s for custom and local ACP engines and 300 s for cloud engines", () => {
    expect(FIRST_OUTPUT_TIMEOUT_LOCAL_MS).toBe(120_000)
    expect(FIRST_OUTPUT_TIMEOUT_CLOUD_MS).toBe(300_000)
    expect(firstOutputTimeoutFor(CUSTOM)).toBe(120_000)
    expect(firstOutputTimeoutFor("acp:local-qwen38")).toBe(120_000)
    for (const cloud of ["claude-code", "codex", "kimi", "cursor", "opencode", "qwen", "openai:openrouter"]) {
      expect(firstOutputTimeoutFor(cloud)).toBe(300_000)
    }
  })

  it("GORA_RUN_FIRST_OUTPUT_TIMEOUT_MS replaces both limits, and 0 turns the watch off", () => {
    process.env.GORA_RUN_FIRST_OUTPUT_TIMEOUT_MS = "5000"
    expect(firstOutputTimeoutFor(CUSTOM)).toBe(5_000)
    expect(firstOutputTimeoutFor("codex")).toBe(5_000)
    process.env.GORA_RUN_FIRST_OUTPUT_TIMEOUT_MS = "0"
    expect(firstOutputTimeoutFor("codex")).toBe(0)
    process.env.GORA_RUN_FIRST_OUTPUT_TIMEOUT_MS = "garbage"
    expect(firstOutputTimeoutFor("codex")).toBe(300_000)
  })

  it("says what happened in Russian: the model did not answer in 2 minutes, try again or pick another model, which engine", () => {
    const message = firstOutputTimeoutMessage({ engine: LABEL, timeoutMs: 120_000 })
    expect(message).toBe(`Модель не ответила за 2 минуты. Попробуйте ещё раз или выберите другую модель. Движок: ${LABEL}.`)
    expect(firstOutputTimeoutMessage({ engine: "Codex", timeoutMs: 300_000 })).toContain("Модель не ответила за 5 минут.")
    expect(firstOutputTimeoutMessage({ engine: "Codex", timeoutMs: 60_000 })).toContain("Модель не ответила за 1 минуту.")
  })

  it("adds the last line of the agent's log when there is one, trimmed", () => {
    const message = firstOutputTimeoutMessage({ engine: LABEL, timeoutMs: 120_000, lastLog: "npm warn\n\nError: connect ECONNREFUSED 172.19.0.9:8080\n\n" })
    expect(message.endsWith("Последняя строка лога агента: Error: connect ECONNREFUSED 172.19.0.9:8080")).toBe(true)
    expect(lastLogLine("a\n" + "x".repeat(500))!.length).toBe(240)
    expect(lastLogLine("  \n ")).toBeNull()
    expect(lastLogLine(null)).toBeNull()
  })

  it("names the engine: a custom agent by its label, a built-in one by its name", () => {
    expect(engineDisplayName(CUSTOM, () => LABEL)).toBe(LABEL)
    expect(engineDisplayName(CUSTOM, () => { throw new Error("no database") })).toBe(CUSTOM)
    expect(engineDisplayName(CUSTOM)).toBe(CUSTOM)
    expect(engineDisplayName("claude-code")).toBe("Claude Code")
    expect(engineDisplayName("kimi")).toBe("Kimi")
  })

  it("speaks English in an English interface", async () => {
    const { withLocale } = await import("../../i18n")
    const message = withLocale("en", () => firstOutputTimeoutMessage({ engine: "Codex", timeoutMs: 120_000, lastLog: "boom" }))
    expect(message).toBe("The model did not respond within 2 minutes. Try again or choose another model. Engine: Codex. Last line of the agent log: boom")
  })
})

describe.skipIf(!process.versions.electron)("RunRegistry first-output watchdog (fake engines)", () => {
  let profileRoot: string
  let db: Db
  let registryModule: RegistryModule
  let counter = 0
  const subChatId = "sub-chat-fo"
  const chatId = "chat-fo"
  const created: RunRegistry[] = []

  const spec = (overrides: Partial<StartRunSpec> & { engine: StartRunSpec["engine"] }): StartRunSpec => {
    counter += 1
    const clientMessageId = `fo-msg-${counter}`
    return {
      clientMessageId,
      subChatId,
      chatId,
      target: "workspace",
      provider: CUSTOM,
      input: { prompt: "привет", cwd: "/tmp/project", mode: "agent" },
      userMessage: { id: clientMessageId, role: "user", parts: [{ type: "text", text: `привет ${counter}` }] },
      ...overrides,
    }
  }
  const registryWith = (options: ConstructorParameters<RegistryModule["RunRegistry"]>[0] = {}) => {
    const reg = new registryModule.RunRegistry({ log: () => {}, cancelGraceMs: 30, stallTimeoutMs: 0, ...options })
    created.push(reg)
    return reg
  }
  const readEvents = (runId: string) =>
    (db.getSqlite().prepare("SELECT seq, type, payload FROM run_events WHERE run_id = ? ORDER BY seq").all(runId) as Array<{ seq: number; type: string; payload: string }>)
      .map((row) => ({ seq: row.seq, type: row.type, chunk: JSON.parse(row.payload) as UIMessageChunk & { errorText?: string } }))
  /** An engine that does nothing until it is aborted, then returns as a cancelled engine does. */
  const silentUntilAborted = (seen?: { aborted: boolean }) => (context: RunEngineContext): Promise<RunOutcome> =>
    new Promise((resolve) => {
      context.signal.addEventListener("abort", () => { if (seen) seen.aborted = true; resolve({ status: "cancelled" }) }, { once: true })
    })

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-runs-first-output-"))
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
    db = await import("../../db")
    db.initDatabase()
    registryModule = await import("../registry")
    const now = new Date()
    db.getDatabase().insert(db.projects).values({ id: "project-fo", name: "P", path: "/tmp/project", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.chats).values({ id: chatId, name: "C", projectId: "project-fo", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.subChats).values({ id: subChatId, name: "S", chatId, messages: "[]", createdAt: now, updatedAt: now }).run()
  })

  afterAll(() => {
    db.closeDatabase()
    rmSync(profileRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    db.getSqlite().prepare("UPDATE sub_chats SET messages = '[]', message_revision = 0, stream_id = NULL WHERE id = ?").run(subChatId)
    db.getSqlite().prepare("DELETE FROM runs").run()
  })

  afterEach(() => {
    for (const reg of created.splice(0)) reg.cancelAll("test over")
  })

  it("fails a run that emits nothing, cancels its engine, and tells the chat why", async () => {
    const reg = registryWith({ firstOutputTimeoutMs: 80 })
    const seen = { aborted: false }
    const kept: string[] = []
    const run = reg.start(spec({
      engineLabel: LABEL,
      onFirstOutputTimeout: (message) => kept.push(message),
      engine: async (context) => {
        context.recordDiagnostics?.(() => "npm warn deprecated x\nError: connect ECONNREFUSED 172.19.0.9:8080\n")
        return silentUntilAborted(seen)(context)
      },
    }))
    const finished = await reg.whenFinished(run.runId)
    expect(seen.aborted).toBe(true)
    expect(finished.status).toBe("failed")
    expect(finished.errorText).toContain("Модель не ответила за 1 секунду. Попробуйте ещё раз или выберите другую модель.")
    expect(finished.errorText).toContain(`Движок: ${LABEL}.`)
    expect(finished.errorText).toContain("Последняя строка лога агента: Error: connect ECONNREFUSED 172.19.0.9:8080")
    expect(finished.errorText).not.toContain("Stalled")
    // The chat gets the message as an error event before the terminal event.
    const events = readEvents(run.runId)
    expect(events.map((e) => e.type)).toEqual(["error", "finish"])
    expect(events[0]!.chunk.errorText).toBe(finished.errorText)
    // The transcript hook received the same text.
    expect(kept).toEqual([finished.errorText])
  })

  it("closes the run itself when the engine ignores the cancel", async () => {
    const reg = registryWith({ firstOutputTimeoutMs: 60 })
    const run = reg.start(spec({ engine: () => new Promise<RunOutcome>(() => {}) }))
    const finished = await reg.whenFinished(run.runId)
    expect(finished.status).toBe("failed")
    expect(finished.errorText).toContain("Модель не ответила")
    expect(finished.errorText).toContain("the engine did not stop")
  })

  it("names an engine without a label by its provider id, and works without diagnostics", async () => {
    const reg = registryWith({ firstOutputTimeoutMs: 60 })
    const run = reg.start(spec({ provider: "codex", engine: silentUntilAborted() }))
    const finished = await reg.whenFinished(run.runId)
    expect(finished.errorText).toContain("Движок: Codex.")
    expect(finished.errorText).not.toContain("Последняя строка лога")
  })

  it("does not fire on a slow but alive stream: the first content event ends the watch, however long the gaps are afterwards", async () => {
    const reg = registryWith({ firstOutputTimeoutMs: 80 })
    const run = reg.start(spec({
      engine: async (context) => {
        await sleep(40)
        context.sink.emit({ type: "start" } as UIMessageChunk)
        context.sink.emit({ type: "text-start", id: "t" } as UIMessageChunk)
        // Longer than the limit, but the engine has shown it is alive: only the stall watchdog judges from here.
        await sleep(200)
        context.sink.emit({ type: "text-delta", id: "t", delta: "ответ" } as UIMessageChunk)
        return { status: "completed" }
      },
    }))
    const finished = await reg.whenFinished(run.runId)
    expect(finished.status).toBe("completed")
    expect(finished.errorText).toBeNull()
    expect(readEvents(run.runId).map((e) => e.type)).toEqual(["start", "text-start", "text-delta", "finish"])
  })

  it("does not fire on a stream that keeps talking", async () => {
    const reg = registryWith({ firstOutputTimeoutMs: 80 })
    const run = reg.start(spec({
      engine: async (context) => {
        for (let i = 0; i < 8; i++) {
          context.sink.emit({ type: "text-delta", id: "t", delta: `${i} ` } as UIMessageChunk)
          await sleep(30)
        }
        return { status: "completed" }
      },
    }))
    expect((await reg.whenFinished(run.runId)).status).toBe("completed")
  })

  it("does not fire once the run is over: a quick answer leaves no timer behind", async () => {
    const reg = registryWith({ firstOutputTimeoutMs: 60 })
    const kept = vi.fn()
    const run = reg.start(spec({ onFirstOutputTimeout: kept, engine: async () => ({ status: "completed" }) }))
    expect((await reg.whenFinished(run.runId)).status).toBe("completed")
    await sleep(150)
    expect(kept).not.toHaveBeenCalled()
  })

  it("a cancelled run is not reported as silent", async () => {
    const reg = registryWith({ firstOutputTimeoutMs: 100 })
    const kept = vi.fn()
    const run = reg.start(spec({ onFirstOutputTimeout: kept, engine: silentUntilAborted() }))
    await sleep(20)
    reg.cancel(run.runId, "Cancelled by user")
    const finished = await reg.whenFinished(run.runId)
    expect(finished).toMatchObject({ status: "cancelled", errorText: "Cancelled by user" })
    await sleep(150)
    expect(kept).not.toHaveBeenCalled()
  })

  it("0 turns the watch off", async () => {
    const reg = registryWith({ firstOutputTimeoutMs: 0 })
    const kept = vi.fn()
    const run = reg.start(spec({
      onFirstOutputTimeout: kept,
      engine: async () => { await sleep(150); return { status: "completed" } },
    }))
    expect((await reg.whenFinished(run.runId)).status).toBe("completed")
    expect(kept).not.toHaveBeenCalled()
  })

  it("uses the engine class: a shorter limit for custom agents than for cloud engines", async () => {
    const reg = registryWith({ firstOutputTimeoutMs: (provider) => (provider.startsWith("acp:") ? 60 : 10_000) })
    const local = reg.start(spec({ provider: CUSTOM, engine: silentUntilAborted() }))
    const cloud = reg.start(spec({ provider: "claude-code", target: "subagent", userMessage: null, engine: silentUntilAborted() }))
    expect((await reg.whenFinished(local.runId)).status).toBe("failed")
    expect(reg.get(cloud.runId)?.status).toBe("running")
    reg.cancel(cloud.runId)
    await reg.whenFinished(cloud.runId)
  })

  it("the stall watchdog's failure reaches the chat as an error event too", async () => {
    let now = 5_000_000
    const reg = registryWith({ now: () => now, stallTimeoutMs: 60_000, watchdogIntervalMs: 3_600_000, firstOutputTimeoutMs: 0 })
    const run = reg.start(spec({
      engine: async (context) => { context.sink.emit({ type: "start" } as UIMessageChunk); return silentUntilAborted()(context) },
    }))
    await sleep(10)
    now += 61 * 60_000
    expect(reg.sweepStalled()).toBe(1)
    const finished = await reg.whenFinished(run.runId)
    expect(finished.errorText).toContain("Stalled")
    const error = readEvents(run.runId).find((e) => e.type === "error")
    expect(error?.chunk.errorText).toBe("Агент не подавал признаков жизни 61 минуту, запуск остановлен. Попробуйте ещё раз.")
  })
})
