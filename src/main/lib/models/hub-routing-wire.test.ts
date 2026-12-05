/**
 * A hub turn with `provider: "auto"` and «Ассистент» set to a local
 * connection reaches the OpenAI-compatible engine end to end through
 * runs.start → routeHubTurn → startEngineRun, with the exact model.
 */
import { beforeEach, expect, it, vi } from "vitest"
import type { ModelCatalog, ModelsConfig } from "../../../shared/model-config"

const fake = vi.hoisted(() => ({
  start: vi.fn(async (..._args: unknown[]) => ({ runId: "accepted", status: "accepted", lastSeq: 0, deduplicated: false })),
  config: null as unknown as ModelsConfig,
  catalog: null as unknown as ModelCatalog,
}))
// The real Claude schema is heavy; a passthrough keeps every field the routing carries over.
vi.mock("../trpc/routers/claude", async () => { const { z } = await import("zod"); return { claudeChatInputSchema: z.object({ chatId: z.string(), subChatId: z.string(), prompt: z.string(), model: z.string().optional(), maxThinkingTokens: z.number().optional() }).passthrough(), claudeAdapter: { id: "claude" } } })
vi.mock("../trpc/routers/codex", async () => { const { z } = await import("zod"); return { codexChatInputSchema: z.object({ chatId: z.string() }) } })
vi.mock("../trpc/routers/acp-engine", async () => { const { z } = await import("zod"); return { acpEngineProviderSchema: z.enum(["cursor", "kimi"]), acpChatInputSchema: z.object({ engine: z.enum(["cursor", "kimi"]), chatId: z.string() }).passthrough(), acpAdapter: { id: "acp" } } })
vi.mock("../runs/engine", async (original) => ({ ...await original<typeof import("../runs/engine")>(), startEngineRun: fake.start }))
vi.mock("../life/mcp-server", async (original) => ({ ...await original<typeof import("../life/mcp-server")>(), isHubChat: (id: string) => id === "hub" }))
vi.mock("../db", async (original) => ({ ...await original<typeof import("../db")>(), getSqlite: () => ({}) }))
vi.mock("../db/kv", () => ({ kv: { getJson: () => null, setJson: () => {}, remove: () => {} } }))
vi.mock("./config", async (original) => ({
  ...await original<typeof import("./config")>(),
  readModelsConfig: () => fake.config,
  getModelCatalog: async () => fake.catalog,
}))

const { runsRouter } = await import("../trpc/routers/runs")
const { openaiCompatibleAdapter } = await import("../openai-compatible/chat")
const { createHeadlessContext } = await import("../trpc")

beforeEach(() => {
  fake.start.mockClear()
  fake.config = { default: { provider: "kimi", model: null, effort: "normal" }, purposes: { hub: { provider: "openai:lfm", model: null, effort: "normal" } }, revision: 1, updatedAt: 0 }
  fake.catalog = { providers: [
    { id: "claude-code", label: "Claude Code", available: true, reason: null, models: [], purposes: ["hub", "tasks", "voice", "oneshot"] },
    { id: "kimi", label: "Kimi", available: true, reason: null, models: [], purposes: ["hub", "tasks", "voice", "oneshot"] },
    { id: "openai:lfm", label: "Мой сервер", available: true, reason: null, kind: "local", defaultModel: "lfm2-8b",
      models: [{ id: "lfm2-8b", name: "lfm2-8b", blurb: "", variants: { fast: "lfm2-8b", normal: "lfm2-8b", deep: "lfm2-8b" } }], purposes: ["hub", "voice", "oneshot"] },
  ] }
})

it("runs.start(auto) on the hub starts the compatible engine with the connection's model", async () => {
  const wire = { provider: "auto" as const, clientMessageId: "m-local", input: { chatId: "hub", subChatId: "hubsub01", cwd: "/home", prompt: "привет", mode: "agent" as const } }
  const out = await runsRouter.createCaller(createHeadlessContext("hub-local-wire")).start(wire)
  expect(out).toMatchObject({ runId: "accepted", resolved: { provider: "openai:lfm", model: "lfm2-8b", source: "purpose", applied: true } })
  expect(fake.start).toHaveBeenCalledTimes(1)
  const [adapter, input, options] = fake.start.mock.calls[0] as [unknown, Record<string, unknown>, Record<string, unknown>]
  expect(adapter).toBe(openaiCompatibleAdapter)
  expect(input).toMatchObject({ chatId: "hub", subChatId: "hubsub01", cwd: "/home", prompt: "привет", model: "lfm2-8b", providerId: "openai:lfm", userMessageId: "m-local" })
  expect(typeof input.runId).toBe("string")
  expect(options).toEqual({ clientMessageId: "m-local" })
})

it("a project chat is never routed to the local model", async () => {
  const wire = { provider: "auto" as const, clientMessageId: "m-proj", input: { chatId: "project-chat", subChatId: "s1", cwd: "/home", prompt: "задача", mode: "agent" as const } }
  const out = await runsRouter.createCaller(createHeadlessContext("hub-local-wire")).start(wire)
  expect(out.resolved.provider).toBe("claude-code")
  expect(fake.start.mock.calls[0]?.[0]).toMatchObject({ id: "claude" })
})

it("an explicit claude-code turn moved by Settings carries a route note to the stored message and the reply", async () => {
  const wire = { provider: "claude-code" as const, clientMessageId: "m-note", input: { chatId: "hub", subChatId: "hubsub01", cwd: "/home", prompt: "привет", mode: "agent" as const, model: "opus" } }
  const out = await runsRouter.createCaller(createHeadlessContext("hub-local-wire")).start(wire)
  expect(out.resolved.routeNote).toMatchObject({ kind: "purpose", asked: { provider: "claude-code", model: "opus" }, ran: { provider: "openai:lfm", model: "lfm2-8b", label: "Мой сервер" } })
  const options = fake.start.mock.calls[0]?.[2] as { routeNote?: unknown }
  expect(options.routeNote).toEqual(out.resolved.routeNote)
})

it("providerSource: user is accepted, and a pick that runs where it was asked carries no note; auto turns carry none", async () => {
  const body = { provider: "kimi" as const, providerSource: "user" as const, clientMessageId: "m-user", input: { chatId: "hub", subChatId: "hubsub01", cwd: "/home", prompt: "привет", mode: "agent" as const } }
  const out = await runsRouter.createCaller(createHeadlessContext("hub-local-wire")).start(body as never)
  expect(out.resolved).toMatchObject({ provider: "kimi", source: "client", routeNote: null })
  const auto = await runsRouter.createCaller(createHeadlessContext("hub-local-wire")).start({ provider: "auto" as const, clientMessageId: "m-auto", input: { chatId: "hub", subChatId: "hubsub01", cwd: "/home", prompt: "привет", mode: "agent" as const } })
  expect(auto.resolved.routeNote).toBeNull()
})
