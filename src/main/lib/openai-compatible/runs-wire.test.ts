import { expect, it, vi } from "vitest"
const fake = vi.hoisted(() => ({ start: vi.fn(async () => ({ runId: "accepted", status: "accepted", lastSeq: 0, deduplicated: false })) }))
vi.mock("../trpc/routers/claude", async () => { const { z } = await import("zod"); return { claudeChatInputSchema: z.object({ chatId: z.string() }), claudeAdapter: { id: "claude" } } })
vi.mock("../trpc/routers/codex", async () => { const { z } = await import("zod"); return { codexChatInputSchema: z.object({ chatId: z.string() }) } })
vi.mock("../trpc/routers/acp-engine", async () => { const { z } = await import("zod"); return { acpEngineProviderSchema: z.enum(["cursor", "kimi"]), acpChatInputSchema: z.object({ engine: z.enum(["cursor", "kimi"]), chatId: z.string() }), acpAdapter: { id: "acp" } } })
vi.mock("../runs/engine", async original => ({ ...await original<typeof import("../runs/engine")>(), startEngineRun: fake.start }))
import { runsRouter, runsStartInputSchema } from "../trpc/routers/runs"
import { openaiCompatibleAdapter } from "./chat"
import { createHeadlessContext } from "../trpc"
const wire = { provider: "openai:opaque-endpoint" as const, clientMessageId: "logical-client-id", input: {
  chatId: "chat", subChatId: "sub", runId: "preferred-run-id", model: "organization/model:exact", prompt: "Fixture", mode: "agent" as const,
} }
it("accepts the exact compatible runs.start wire and derives identity only from its envelope", async () => {
  expect(runsStartInputSchema.safeParse(wire).success).toBe(true)
  expect(await runsRouter.createCaller(createHeadlessContext("compatible-wire-fixture")).start(wire)).toMatchObject({ runId: "accepted" })
  expect(fake.start).toHaveBeenCalledExactlyOnceWith(openaiCompatibleAdapter, { ...wire.input, providerId: wire.provider, userMessageId: wire.clientMessageId }, { clientMessageId: wire.clientMessageId })
})
it("refuses invalid endpoint IDs and missing stable client identity", () => {
  expect(runsStartInputSchema.safeParse({ ...wire, provider: "openai:../invalid" }).success).toBe(false)
  expect(runsStartInputSchema.safeParse({ ...wire, clientMessageId: "" }).success).toBe(false)
})
