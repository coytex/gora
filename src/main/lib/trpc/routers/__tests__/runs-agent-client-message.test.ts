/**
 * runs.start stamps `agent:` on the clientMessageId of agent-token callers (the
 * gora CLI, a prompt-injectable automation) so the Hub skills tool never takes
 * their prompt for the owner's typed message. Engines are faked; nothing runs.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const fake = vi.hoisted(() => ({ start: vi.fn(async (..._args: unknown[]) => ({ runId: "accepted", status: "accepted", lastSeq: 0, deduplicated: false })) }))
vi.mock("../claude", async () => { const { z } = await import("zod"); return { claudeChatInputSchema: z.object({ chatId: z.string() }), claudeAdapter: { id: "claude" } } })
vi.mock("../codex", async () => { const { z } = await import("zod"); return { codexChatInputSchema: z.object({ chatId: z.string() }) } })
vi.mock("../acp-engine", async () => { const { z } = await import("zod"); return { acpEngineProviderSchema: z.enum(["cursor", "kimi"]), acpChatInputSchema: z.object({ engine: z.enum(["cursor", "kimi"]), chatId: z.string() }), acpAdapter: { id: "acp" } } })
vi.mock("../../../runs/engine", async (original) => ({ ...(await original<typeof import("../../../runs/engine")>()), startEngineRun: fake.start }))

import { DEFAULT_AGENT_SCOPES, LOCKED_ASSISTANT_SCOPE } from "../../../../../shared/agent-scopes"
import { createHeadlessContext, router, type CallerIdentity } from "../../index"
import { runsRouter, stampAgentClientMessageId } from "../runs"

const turn = (clientMessageId: string) => ({
  provider: "openai:opaque-endpoint" as const,
  clientMessageId,
  input: { chatId: "chat", subChatId: "sub", runId: "run-1", model: "org/model", prompt: "Fixture", mode: "agent" as const },
})
const agent: CallerIdentity = { kind: "agent", tokenId: "token-1", scopes: DEFAULT_AGENT_SCOPES }
const locked: CallerIdentity = { kind: "agent", tokenId: "token-2", scopes: [LOCKED_ASSISTANT_SCOPE], deviceId: "phone", lockedSubChatId: "sub" }
// Mounted like the server's merged router, so agent scopes see the real `runs.start` path.
const app = router({ runs: runsRouter })
const callerOf = (identity: CallerIdentity) => app.createCaller({ identity, getWindow: () => null }).runs
const startedWith = () => (fake.start.mock.calls.at(-1)![2] as { clientMessageId: string }).clientMessageId

beforeEach(() => fake.start.mockClear())

describe("runs.start clientMessageId of agent tokens", () => {
  it("stamps `agent:` on an agent token's id, for the engine and for the user message", async () => {
    await callerOf(agent).start(turn("cli-1"))
    expect(startedWith()).toBe("agent:cli-1")
    expect(fake.start.mock.calls.at(-1)![1]).toMatchObject({ userMessageId: "agent:cli-1" })
  })

  it("is idempotent: a retry, or an id that already has the prefix, maps to the same run id", async () => {
    await callerOf(agent).start(turn("cli-1"))
    const first = startedWith()
    await callerOf(agent).start(turn("cli-1"))
    expect(startedWith()).toBe(first)
    await callerOf(agent).start(turn("agent:cli-1"))
    expect(startedWith()).toBe("agent:cli-1")
  })

  it("leaves device, local renderer and internal callers as they are", async () => {
    for (const identity of [{ kind: "device", deviceId: "phone" }, { kind: "local-renderer", windowId: 1 }, createHeadlessContext("test").identity] as CallerIdentity[]) {
      await callerOf(identity).start(turn("owner-typed"))
      expect(startedWith()).toBe("owner-typed")
    }
  })

  it("leaves a locked-assistant token's id unchanged", () => {
    expect(stampAgentClientMessageId(locked, "lock-1")).toBe("lock-1")
    expect(stampAgentClientMessageId(agent, "lock-1")).toBe("agent:lock-1")
  })
})
