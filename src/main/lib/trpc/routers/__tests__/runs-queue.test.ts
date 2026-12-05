/**
 * runs.queue: a message to a sub-chat with a turn in flight waits behind it (no replacement) and is acknowledged at once;
 * an idle sub-chat starts it like runs.start. Engines and the registry are faked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const fake = vi.hoisted(() => ({
  start: vi.fn(async (..._args: unknown[]) => ({ runId: "accepted", status: "accepted", lastSeq: 0, deduplicated: false })),
  busy: false,
  finish: null as null | (() => void),
}))
vi.mock("../claude", async () => { const { z } = await import("zod"); return { claudeChatInputSchema: z.object({ chatId: z.string() }), claudeAdapter: { id: "claude" } } })
vi.mock("../codex", async () => { const { z } = await import("zod"); return { codexChatInputSchema: z.object({ chatId: z.string() }) } })
vi.mock("../acp-engine", async () => { const { z } = await import("zod"); return { acpEngineProviderSchema: z.enum(["cursor", "kimi"]), acpChatInputSchema: z.object({ engine: z.enum(["cursor", "kimi"]), chatId: z.string() }), acpAdapter: { id: "acp" } } })
vi.mock("../../../runs/engine", async (original) => ({ ...(await original<typeof import("../../../runs/engine")>()), startEngineRun: fake.start }))
vi.mock("../../../runs/registry", async (original) => ({
  ...(await original<typeof import("../../../runs/registry")>()),
  getRunRegistry: () => ({
    isActive: () => fake.busy,
    activeForSubChat: () => (fake.busy ? { id: "run-busy" } : null),
    whenFinished: () => new Promise<void>((resolve) => { fake.finish = () => { fake.busy = false; resolve() } }),
  }),
}))

import { DEFAULT_AGENT_SCOPES, isProcedureAllowedForScopes } from "../../../../../shared/agent-scopes"
import { router, type CallerIdentity } from "../../index"
import { runsRouter } from "../runs"

const turn = (clientMessageId: string, prompt = "Fixture") => ({
  provider: "openai:opaque-endpoint" as const,
  clientMessageId,
  input: { chatId: "chat", subChatId: "sub", runId: `run-${clientMessageId}`, model: "org/model", prompt, mode: "agent" as const },
})
const agent: CallerIdentity = { kind: "agent", tokenId: "token-1", scopes: DEFAULT_AGENT_SCOPES }
const caller = router({ runs: runsRouter }).createCaller({ identity: agent, getWindow: () => null }).runs

beforeEach(() => { fake.start.mockClear(); fake.busy = false; fake.finish = null })

describe("runs.queue", () => {
  it("is granted by the runs:start scope", () => {
    expect(isProcedureAllowedForScopes("runs.queue", DEFAULT_AGENT_SCOPES)).toBe(true)
    expect(isProcedureAllowedForScopes("runs.queue", ["runs:read"])).toBe(false)
  })

  it("starts at once when the sub-chat is idle", async () => {
    const result = await caller.queue(turn("a")) as { runId?: string; queued?: boolean }
    expect(result.queued).toBeUndefined()
    expect(result.runId).toBe("accepted")
    expect(fake.start).toHaveBeenCalledTimes(1)
  })

  it("queues behind a turn in flight, answers at once, and starts one merged turn when it ends", async () => {
    fake.busy = true
    const first = await caller.queue(turn("b", "one")) as { queued?: boolean; activeRunId?: string; position?: number; status?: string }
    expect(first).toMatchObject({ queued: true, status: "queued", activeRunId: "run-busy", position: 1 })
    const second = await caller.queue(turn("c", "two")) as { position?: number }
    expect(second.position).toBe(2)
    expect(fake.start).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(fake.finish).not.toBeNull())
    fake.finish!()
    await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(1))
    expect((fake.start.mock.calls[0]![1] as { prompt: string }).prompt).toBe("one\n\ntwo")
  })

  it("queuedStatus follows a queued message: waiting, then the run it started", async () => {
    fake.busy = true
    await caller.queue(turn("s1", "one"))
    await caller.queue(turn("s2", "two"))
    expect(await caller.queuedStatus({ subChatId: "sub", clientMessageId: "s1" })).toEqual({ state: "waiting" })
    await vi.waitFor(() => expect(fake.finish).not.toBeNull())
    fake.finish!()
    await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(1))
    // Both messages joined one merged turn and see its run, even though that run may be over before anyone polls.
    await vi.waitFor(async () => expect(await caller.queuedStatus({ subChatId: "sub", clientMessageId: "s2" })).toEqual({ state: "started", runId: "accepted" }))
    expect(await caller.queuedStatus({ subChatId: "sub", clientMessageId: "s1" })).toEqual({ state: "started", runId: "accepted" })
    expect(await caller.queuedStatus({ subChatId: "sub", clientMessageId: "never-sent" })).toEqual({ state: "unknown" })
  })

  it("queuedStatus reports why a queued message did not start", async () => {
    fake.busy = true
    fake.start.mockRejectedValueOnce(new Error("bad provider"))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await caller.queue(turn("f1"))
    await vi.waitFor(() => expect(fake.finish).not.toBeNull())
    fake.finish!()
    await vi.waitFor(async () => expect(await caller.queuedStatus({ subChatId: "sub", clientMessageId: "f1" })).toEqual({ state: "failed", error: "bad provider" }))
    warn.mockRestore()
  })

  it("queuedStatus is a runs:read procedure", () => {
    expect(isProcedureAllowedForScopes("runs.queuedStatus", ["runs:read"])).toBe(true)
    expect(isProcedureAllowedForScopes("runs.queuedStatus", ["runs:start"])).toBe(false)
  })
})
