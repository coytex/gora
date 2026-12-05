import { mkdtempSync, mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ releases: [] as Array<() => void>, providerCalls: 0, credentials: { revision: 0 } }))
vi.mock("../provider-credentials", () => ({ getProviderCredentialService: () => state.credentials }))
vi.mock("./config", () => ({ getOpenAICompatibleProvider: async () => {
  await new Promise<void>(resolve => state.releases.push(resolve))
  return { id: "openai:lifecycle", name: "Synthetic", baseUrl: "https://synthetic.invalid/v1", apiKey: "SYNTHETIC_ONLY", enabled: true, models: ["exact/model"], defaultModel: "exact/model" }
} }))
vi.mock("../life/mcp-server", () => ({ isHubChat: () => false, createLifeAcpTools: () => ({}) }))
vi.mock("../life/hub-turn", () => ({ prepareHubContextAsync: async () => null, prepareHubContext: () => null, runHubPostTurn: () => {}, extractAssistantText: () => "" }))
vi.mock("../project-orchestrator/tools", () => ({ createProjectAcpTools: () => ({}) }))
vi.mock("../subagents/managed-tools", () => ({ MANAGED_SUBAGENT_GUIDE: "Synthetic", createManagedAcpTools: () => ({}) }))
vi.mock("./runtime", async original => {
  const actual = await original<typeof import("./runtime")>()
  return { ...actual, compatibleLanguageModel: (provider: any, model: string) => actual.compatibleLanguageModel(provider, model, async () => {
    state.providerCalls++
    const chunks = [{ role: "assistant", content: "SYNTHETIC_LIFECYCLE_ONLY" }, {}].map((delta, i) => ({
      id: "lifecycle-fixture", object: "chat.completion.chunk", created: 1, model,
      choices: [{ index: 0, delta, finish_reason: i ? "stop" : null }],
    }))
    return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  }) }
})

let profileRoot: string
let db: typeof import("../db")
let chat: typeof import("./chat")
let runs: typeof import("../runs/registry")
let registry: InstanceType<typeof import("../runs/registry").RunRegistry>
beforeAll(async () => {
  profileRoot = mkdtempSync(join(tmpdir(), "gora-compatible-lifecycle-"))
  mkdirSync(join(profileRoot, "workspace"))
  const { installRuntime } = await import("../../runtime")
  const { createTestRuntime } = await import("../../runtime/testing")
  installRuntime(createTestRuntime({ profileRoot }))
  db = await import("../db"); db.initDatabase()
  runs = await import("../runs/registry"); chat = await import("./chat")
  db.getDatabase().insert(db.projects).values({ id: "project", name: "Synthetic", path: join(profileRoot, "workspace") }).run()
  db.getDatabase().insert(db.chats).values({ id: "chat", projectId: "project", name: "Synthetic", worktreePath: join(profileRoot, "workspace") }).run()
  db.getDatabase().insert(db.subChats).values({ id: "sub", chatId: "chat", messages: "[]" }).run()
  registry = new runs.RunRegistry({ log: () => {}, flushIntervalMs: 5 })
  runs.setRunRegistry(registry)
})
afterAll(async () => {
  state.releases.forEach(release => release())
  registry.cancelAll("Lifecycle fixture cleanup")
  await Promise.all(registry.listActive().map(run => registry.whenFinished(run.id)))
  runs.setRunRegistry(null)
  db.closeDatabase()
  rmSync(profileRoot, { recursive: true, force: true })
})

it.skipIf(!process.versions.electron)("cuts off held preparations without waiting for config and rejects late continuations before closed DB access", async () => {
  const start = (id: string) => chat.startOpenAICompatibleRun({ chatId: "chat", subChatId: "sub", runId: crypto.randomUUID(), userMessageId: id,
    providerId: "openai:lifecycle", model: "exact/model", prompt: "Synthetic shutdown race", mode: "agent" })
  const settle = (promise: ReturnType<typeof start>) => promise.then(accepted => ({ accepted }), rejected => ({ rejected }))
  const beforeClose = settle(start("before-close"))
  const afterClose = settle(start("after-close"))
  await vi.waitFor(() => expect(state.releases).toHaveLength(2))
  // Both config promises remain unresolved: shutdown must not wait for them.
  await chat.abortAllOpenAICompatibleRuns()
  state.releases[0]!()
  const early = await beforeClose
  if ("accepted" in early) await registry.whenFinished(early.accepted.runId)
  const runCount = db.getSqlite().prepare("SELECT COUNT(*) AS n FROM runs").get()
  const messages = JSON.parse((db.getSqlite().prepare("SELECT messages FROM sub_chats WHERE id='sub'").get() as any).messages)
  db.closeDatabase()
  const rawGetter = vi.spyOn(db, "getSqlite")
  const ormGetter = vi.spyOn(db, "getDatabase")
  let late: Awaited<typeof afterClose>
  let rawCalls = 0, ormCalls = 0
  try {
    state.releases[1]!()
    late = await afterClose
    rawCalls = rawGetter.mock.calls.length; ormCalls = ormGetter.mock.calls.length
  } finally { rawGetter.mockRestore(); ormGetter.mockRestore() }
  expect(early).toMatchObject({ rejected: { code: "PRECONDITION_FAILED" } })
  expect(late!).toMatchObject({ rejected: { code: "PRECONDITION_FAILED" } })
  expect(runCount).toEqual({ n: 0 })
  expect(messages).toEqual([])
  expect(state.providerCalls).toBe(0)
  expect(rawCalls).toBe(0)
  expect(ormCalls).toBe(0)
  expect(db.isDatabaseOpen()).toBe(false)
})
