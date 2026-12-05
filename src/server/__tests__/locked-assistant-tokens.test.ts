/**
 * Locked-assistant tokens (a phone's lock-screen credential): issue/rotate/
 * revoke, death with the device, the scope list and the sub-chat confinement
 * of runs.*, deviceActions.report and chats.getSubChat.
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/server/__tests__/locked-assistant-tokens.test.ts
 */
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../main/lib/db/migrate"
import { beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../../main/lib/db/schema"
import { chats, projects, subChats } from "../../main/lib/db/schema"

let sqlite: Database.Database
let db: ReturnType<typeof drizzle<typeof schema>>
const runs = new Map<string, { id: string; subChatId: string }>()
vi.mock("../../main/lib/db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, isDatabaseOpen: () => true }))
vi.mock("../../main/lib/runs/registry", async (orig) => ({
  ...(await orig<object>()),
  getRunRegistry: () => ({ get: (id: string) => runs.get(id) ?? null, cancel: () => true, latestForSubChat: () => null }),
}))

const { DeviceRegistry, resolveCallerIdentity } = await import("../auth")
const { LockedAssistantTokenRegistry } = await import("../locked-assistant-tokens")
const { createRuntimeRouter } = await import("../runtime-router")
const { normalizeScopes } = await import("../agent-tokens")
const { isProcedureAllowedForScopes, LOCKED_ASSISTANT_SCOPE } = await import("../../shared/agent-scopes")
const { createNodeEventSink } = await import("../../main/runtime/node/events")
const { runsRouter, assertLockedAssistantStart } = await import("../../main/lib/trpc/routers/runs")
const { deviceActionsRouter } = await import("../../main/lib/trpc/routers/reminders")
const { chatsRouter } = await import("../../main/lib/trpc/routers/chats")
const { router } = await import("../../main/lib/trpc")
// Mounted like the server's merged router, so scope paths are the real ones.
const app = router({ runs: runsRouter, deviceActions: deviceActionsRouter, chats: chatsRouter })

let devices: InstanceType<typeof DeviceRegistry>
let locked: InstanceType<typeof LockedAssistantTokenRegistry>
let deviceId: string
let hubSubChat: string
let otherSubChat: string

beforeEach(() => {
  sqlite = new Database(":memory:")
  db = drizzle(sqlite, { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
  devices = new DeviceRegistry({ sqlite })
  locked = new LockedAssistantTokenRegistry({ sqlite })
  devices.onRevoked((id) => locked.revokeForDevice(id))
  deviceId = devices.create({ label: "Pixel", platform: "android" }).device.id
  db.insert(projects).values({ id: "p", name: "P", path: "/tmp/p" }).run()
  db.insert(chats).values({ id: "hub", name: "Hub", kind: "hub", projectId: "p" }).run()
  db.insert(chats).values({ id: "ws", name: "Work", projectId: "p" }).run()
  hubSubChat = db.insert(subChats).values({ chatId: "hub", name: "Main", messages: "[]" }).returning().get().id
  otherSubChat = db.insert(subChats).values({ chatId: "ws", name: "Code", messages: "[]" }).returning().get().id
  runs.clear()
})

const runtime = () =>
  createRuntimeRouter({ registry: devices, lockedAssistantTokens: locked, health: () => ({}) as never, events: createNodeEventSink() }).createCaller({
    identity: { kind: "device", deviceId },
    getWindow: () => null,
  })
const identityOf = (token: string) => resolveCallerIdentity(devices, undefined, token, locked)
const ctxOf = (token: string) => ({ identity: identityOf(token), getWindow: () => null })

describe("locked-assistant tokens", () => {
  it("issue creates the «Экран блокировки» hub sub-chat and a token bound to it; rotate kills the old one", async () => {
    const first = await runtime().lockedAssistant.issue({})
    expect(first.token.startsWith("gla_")).toBe(true)
    expect(first.chatId).toBe("hub")
    expect(db.select().from(subChats).all().find((s) => s.id === first.subChatId)?.name).toBe("Экран блокировки")
    expect(identityOf(first.token)).toMatchObject({ kind: "agent", scopes: [LOCKED_ASSISTANT_SCOPE], deviceId, lockedSubChatId: first.subChatId })
    expect(sqlite.prepare("SELECT token_hash FROM api_locked_assistant_tokens").all()).not.toContainEqual({ token_hash: first.token })

    const second = await runtime().lockedAssistant.issue({ subChatId: hubSubChat })
    expect(second.subChatId).toBe(hubSubChat)
    expect(() => identityOf(first.token)).toThrow(/locked-assistant/)
    expect(identityOf(second.token)).toMatchObject({ lockedSubChatId: hubSubChat })
    expect(await runtime().lockedAssistant.status()).toMatchObject({ active: true, subChatId: hubSubChat })
  })

  it("refuses a non-hub sub-chat; revoke and device revocation end the token", async () => {
    await expect(runtime().lockedAssistant.issue({ subChatId: otherSubChat })).rejects.toThrow(/hub sub-chat/)
    const a = await runtime().lockedAssistant.issue({ subChatId: hubSubChat })
    expect(await runtime().lockedAssistant.revoke()).toEqual({ revoked: 1 })
    expect(() => identityOf(a.token)).toThrow()
    const b = await runtime().lockedAssistant.issue({ subChatId: hubSubChat })
    devices.revoke(deviceId)
    expect(() => identityOf(b.token)).toThrow()
    expect(locked.activeForDevice(deviceId)).toBeNull()
  })

  it("only a device manages it: the locked token itself cannot issue or rotate", async () => {
    const { token } = await runtime().lockedAssistant.issue({ subChatId: hubSubChat })
    const asLocked = createRuntimeRouter({ registry: devices, lockedAssistantTokens: locked, health: () => ({}) as never, events: createNodeEventSink() }).createCaller(ctxOf(token))
    await expect(asLocked.lockedAssistant.issue({})).rejects.toThrow()
    await expect(asLocked.listDevices()).rejects.toThrow(/scopes do not allow/)
  })

  it("the scope reaches only the lock-screen procedures and cannot be minted as an agent scope", () => {
    const scopes = [LOCKED_ASSISTANT_SCOPE]
    for (const path of ["runs.start", "runs.attach", "runs.get", "runs.cancel", "deviceActions.report", "chats.getSubChat", "runtime.whoami"]) {
      expect(isProcedureAllowedForScopes(path, scopes)).toBe(true)
    }
    for (const path of ["runs.listActive", "chats.list", "finance.liabilities.list", "people.list", "notes.list", "runtime.agentTokens.create", "files.list", "reminders.upcoming"]) {
      expect(isProcedureAllowedForScopes(path, scopes)).toBe(false)
    }
    expect(() => normalizeScopes([LOCKED_ASSISTANT_SCOPE])).toThrow(/Unknown agent scope/)
  })

  it("runs.start: locked hub turns in its own sub-chat only, on restrictable engines", async () => {
    const { token } = await runtime().lockedAssistant.issue({ subChatId: hubSubChat })
    const identity = identityOf(token)
    const turn = (over: Record<string, unknown> = {}, provider = "claude-code") =>
      ({ provider, clientMessageId: "m1", input: { subChatId: hubSubChat, chatId: "hub", prompt: "привет", cwd: "/tmp", deviceContext: { locked: true }, ...over } }) as never
    expect(() => assertLockedAssistantStart(identity, turn())).not.toThrow()
    expect(() => assertLockedAssistantStart(identity, turn({ deviceContext: { locked: false } }))).toThrow(/locked: true/)
    expect(() => assertLockedAssistantStart(identity, turn({ deviceContext: undefined }))).toThrow(/locked: true/)
    expect(() => assertLockedAssistantStart(identity, turn({ subChatId: otherSubChat, chatId: "ws" }))).toThrow(/lock-screen chat/)
    expect(() => assertLockedAssistantStart(identity, turn({ chatId: "ws" }))).toThrow(/lock-screen chat/)
    expect(() => assertLockedAssistantStart(identity, turn({}, "codex"))).toThrow(/LOCKED_UNSUPPORTED/)
    // Device callers are untouched.
    expect(() => assertLockedAssistantStart({ kind: "device", deviceId }, turn({ deviceContext: undefined, subChatId: otherSubChat }))).not.toThrow()
    await expect(app.createCaller(ctxOf(token)).runs.start(turn({ subChatId: otherSubChat, chatId: "ws" }))).rejects.toThrow(/lock-screen chat/)
  })

  it("runs, device-action reports and the transcript: own sub-chat only", async () => {
    const { token } = await runtime().lockedAssistant.issue({ subChatId: hubSubChat })
    runs.set("mine", { id: "mine", subChatId: hubSubChat })
    runs.set("theirs", { id: "theirs", subChatId: otherSubChat })
    const caller = app.createCaller(ctxOf(token)).runs
    expect(await caller.get({ runId: "mine" })).toMatchObject({ id: "mine" })
    await expect(caller.get({ runId: "theirs" })).rejects.toThrow(/lock-screen chat/)
    await expect(caller.cancel({ runId: "theirs" })).rejects.toThrow(/lock-screen chat/)
    await expect(caller.latestForSubChat({ subChatId: otherSubChat })).rejects.toThrow(/lock-screen chat/)
    await expect(app.createCaller(ctxOf(token)).deviceActions.report({ runId: "theirs", toolCallId: "t", ok: true })).rejects.toThrow(/lock-screen chat/)
    await expect(app.createCaller(ctxOf(token)).chats.getSubChat({ id: otherSubChat })).rejects.toThrow(/lock-screen chat/)
    expect(await app.createCaller(ctxOf(token)).chats.getSubChat({ id: hubSubChat, includeMessages: false })).toMatchObject({ id: hubSubChat })
  })
})
