/** The settings-side service: the token goes in and never comes out, start/stop/boot, who an agent may write to. Needs Electron's Node. */
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import * as schema from "../../db/schema"
import { startTelegramIfEnabled, TelegramService, TelegramServiceError } from "../service"
import { TelegramStore } from "../store"
import { FakePort } from "./fake-port"
import { boundKv, SKIP } from "./harness"
import { FAKE_TOKEN, MockTelegramBotApi } from "./mock-bot-api"

describe.skipIf(SKIP)("TelegramService", () => {
  let sqlite: Database.Database
  let mock: MockTelegramBotApi
  let port: FakePort
  let token: string | null
  let service: TelegramService

  beforeEach(async () => {
    sqlite = new Database(":memory:")
    migrateDatabase(drizzle(sqlite, { schema }) as never, REPO_MIGRATIONS_DIR)
    mock = new MockTelegramBotApi()
    const baseUrl = await mock.start()
    port = new FakePort()
    token = null
    service = new TelegramService({
      store: new TelegramStore(sqlite), kv: boundKv(sqlite), port, baseUrl: () => baseUrl,
      fingerprint: (value) => `fp-${value.length}`,
      readToken: () => token, saveToken: (value) => { token = value }, clearToken: () => { token = null },
      gatewayOptions: { pollTimeoutSeconds: 1, botOptions: { gapMs: () => 0, editIntervalMs: 10, ownerLocale: () => "ru" } },
    })
  })
  afterEach(async () => { await service.shutdown(); await mock.stop(); sqlite.close() })

  it("checks the token with Telegram before keeping it, and never returns it", async () => {
    await expect(service.setToken("not-a-token")).rejects.toMatchObject({ code: "bad_token" })
    await expect(service.setToken("123456789:WRONG-token-wrong-token-wrong")).rejects.toBeInstanceOf(TelegramServiceError)
    expect(token).toBeNull()
    const saved = await service.setToken(` ${FAKE_TOKEN} `)
    expect(saved.botUsername).toBe("gora_test_bot")
    expect(token).toBe(FAKE_TOKEN)
    const status = service.status()
    expect(status).toMatchObject({ hasToken: true, botUsername: "gora_test_bot", enabled: false, running: false, mode: "polling" })
    expect(JSON.stringify(status)).not.toContain(FAKE_TOKEN)
    expect(JSON.stringify(status)).not.toContain("FAKE-test-token")
    expect(status.fingerprint).toBe(`fp-${FAKE_TOKEN.length}`)
    await service.clearToken()
    expect(service.status()).toMatchObject({ hasToken: false, fingerprint: null })
  })

  it("starts and stops; the switch survives for boot; a refused token fails the start with a reason", async () => {
    await expect(service.start()).rejects.toMatchObject({ code: "no_token" })
    token = "123456789:WRONG-token-wrong-token-wrong"
    await expect(service.start()).rejects.toMatchObject({ code: "bad_token" })
    expect(service.status().lastError).toContain("401")
    token = FAKE_TOKEN
    await service.start()
    expect(service.status()).toMatchObject({ enabled: true, running: true, botUsername: "gora_test_bot", lastError: null })
    expect(service.isEnabled()).toBe(true)
    await service.stop()
    expect(service.status()).toMatchObject({ enabled: false, running: false })
    // Boot: starts only when switched on and a token exists.
    await startTelegramIfEnabled(service)
    expect(service.status().running).toBe(false)
    sqlite.prepare("INSERT INTO hub_runtime (key, value) VALUES ('telegram.enabled', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run()
    await startTelegramIfEnabled(service)
    expect(service.status().running).toBe(true)
  })

  it("issues role-bound codes, lists and removes users, allows groups, binds chats", async () => {
    const { code, role } = service.issuePairing("viewer")
    expect(code).toHaveLength(8)
    expect(role).toBe("viewer")
    expect(service.status().pairing?.role).toBe("viewer")
    service.auth.redeem({ userId: "5", displayName: "Анна", username: "anna" }, code)
    expect(service.users()).toMatchObject([{ userId: "5", role: "viewer", username: "anna" }])
    expect(service.setUserRole("5", "member")).toBe(true)
    expect(() => service.setUserRole("5", "root" as never)).toThrow(TelegramServiceError)
    service.store.upsertChat({ chatId: -9, topicId: null, title: "Team", kind: "supergroup", now: 1 })
    expect(service.setChatAllowed("-9", true)).toBe(true)
    expect(service.setChatMode("-9", "all")).toBe(true)
    await service.setBinding("-9", "project", "p-catalog")
    const [chat] = service.chats()
    expect(chat).toMatchObject({ chatKey: "-9", allowed: true, mode: "all", binding: { kind: "project", targetId: "p-catalog", projectId: "p-catalog" } })
    await expect(service.setBinding("-9", "project", "nope")).rejects.toMatchObject({ code: "not_found" })
    await service.setBinding("-9", null, null)
    expect(service.chats()[0]!.binding).toBeNull()
    expect(service.removeUser("5")).toBe(true)
    expect(service.users()).toEqual([])
    expect(service.audit().map((row) => row.action)).toEqual(["settings.unbind", "settings.bind"])
    await expect(service.setMode("webhook")).rejects.toMatchObject({ code: "bad_input" })
  })

  it("an agent may write only to the chats bound to its own chat or project, and only while the bot runs and the chat is allowed", async () => {
    token = FAKE_TOKEN
    service.store.upsertChat({ chatId: -9, topicId: null, title: "Team", kind: "supergroup", now: 1 })
    service.store.upsertChat({ chatId: 77, topicId: null, title: "Анна", kind: "private", now: 1 })
    service.store.pairUser({ userId: "77", displayName: "Анна", username: null, role: "member", now: 1 })
    service.store.setBinding({ chatKey: "-9", kind: "project", targetId: "p-catalog", subChatId: null, projectId: "p-catalog", updatedBy: "1", now: 1 })
    service.store.setBinding({ chatKey: "77", kind: "agent", targetId: "writer", subChatId: "agent-writer-1", projectId: null, updatedBy: "1", now: 1 })
    expect(await service.boundChatsFor({ chatId: "chat-p-catalog" })).toEqual([])
    await service.start()
    // The group is not allowed yet.
    expect(await service.boundChatsFor({ chatId: "chat-p-catalog" })).toEqual([])
    service.setChatAllowed("-9", true)
    expect(await service.boundChatsFor({ chatId: "chat-p-catalog" })).toEqual(["-9"])
    expect(await service.boundChatsFor({ chatId: "chat-p-contour" })).toEqual([])
    expect(await service.boundChatsFor({ chatId: "chat-agent-writer-1" })).toEqual(["77"])
    expect(await service.notify("77", "Готово: **отчёт**")).toBe(true)
    expect(mock.lastText(77)).toBe("Готово: <b>отчёт</b>")
  })

  it("changing the mode restarts the bot and re-arms WhatsApp Business (its sweeper and pending timers)", async () => {
    token = FAKE_TOKEN
    await service.start()
    const calls: string[] = []
    const { start, stop } = service.whatsapp
    service.whatsapp.start = () => { calls.push("start"); start.call(service.whatsapp) }
    service.whatsapp.stop = () => { calls.push("stop"); stop.call(service.whatsapp) }
    await service.setMode("webhook", "https://gora.example.com")
    expect(service.status().running).toBe(true)
    expect(calls).toEqual(["stop", "start"])
  })

  it("status never returns the webhook's secret path or token", async () => {
    token = FAKE_TOKEN
    await service.setMode("webhook", "https://gora.example.com")
    const stored = boundKv(sqlite).getJson<{ secretPath: string; secretToken: string }>("telegram.webhook")!
    expect(stored.secretPath).toBeTruthy()
    const status = service.status()
    expect(status.mode).toBe("webhook")
    expect(status.webhook).toEqual({ publicUrl: "https://gora.example.com" })
    const json = JSON.stringify(status)
    expect(json).not.toContain(stored.secretPath)
    expect(json).not.toContain(stored.secretToken)
    expect(json).not.toContain("secretPath")
    expect(json).not.toContain("secretToken")
  })

  it("a removed user's DM no longer receives what an agent writes; a role that cannot see a private project is skipped", async () => {
    token = FAKE_TOKEN
    await service.start()
    service.store.upsertChat({ chatId: 55, topicId: null, title: "Вера", kind: "private", now: 1 })
    service.store.setBinding({ chatKey: "55", kind: "project", targetId: "p-catalog", subChatId: null, projectId: "p-catalog", updatedBy: "1", now: 1 })
    service.store.upsertChat({ chatId: 56, topicId: null, title: "Олег", kind: "private", now: 1 })
    service.store.setBinding({ chatKey: "56", kind: "project", targetId: "p-secret", subChatId: null, projectId: "p-secret", updatedBy: "1", now: 1 })
    expect(await service.boundChatsFor({ chatId: "chat-p-catalog" })).toEqual([])
    service.store.pairUser({ userId: "55", displayName: "Вера", username: null, role: "member", now: 1 })
    service.store.pairUser({ userId: "56", displayName: "Олег", username: null, role: "member", now: 1 })
    expect(await service.boundChatsFor({ chatId: "chat-p-catalog" })).toEqual(["55"])
    // A member may not read a private project, so its notices do not go to a member's DM.
    expect(await service.boundChatsFor({ chatId: "chat-p-secret" })).toEqual([])
    expect(service.removeUser("55")).toBe(true)
    expect(service.store.getBinding("55")).toBeNull()
    expect(await service.boundChatsFor({ chatId: "chat-p-catalog" })).toEqual([])
  })

  it("replacing or clearing the token forgets the old bot's getUpdates offset", async () => {
    const kv = boundKv(sqlite)
    kv.set("telegram.offset", "999")
    await service.setToken(FAKE_TOKEN)
    expect(kv.get("telegram.offset")).toBeNull()
    kv.set("telegram.offset", "999")
    await service.clearToken()
    expect(kv.get("telegram.offset")).toBeNull()
  })

  it("a start that failed at boot is retried until it works (and not after the owner switched the bot off)", async () => {
    const retrying = new TelegramService({
      store: new TelegramStore(sqlite), kv: boundKv(sqlite), port, baseUrl: () => mock.baseUrl, fingerprint: () => "fp",
      readToken: () => token, saveToken: (value) => { token = value }, clearToken: () => { token = null },
      startRetryMs: { initial: 20, max: 40 },
      gatewayOptions: { pollTimeoutSeconds: 1, botOptions: { gapMs: () => 0, editIntervalMs: 10, ownerLocale: () => "ru" } },
    })
    try {
      token = FAKE_TOKEN
      sqlite.prepare("INSERT INTO hub_runtime (key, value) VALUES ('telegram.enabled', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run()
      mock.failNext("getMe", { status: 502, description: "Bad Gateway" })
      mock.failNext("getMe", { status: 502, description: "Bad Gateway" })
      await startTelegramIfEnabled(retrying)
      expect(retrying.status().running).toBe(false)
      await mock.waitFor(() => retrying.status().running, 15000, "the retry started the bot")
      await retrying.shutdown()
      // Switched off while a retry is pending: nothing starts.
      await retrying.stop()
      mock.failNext("getMe", { status: 502, description: "Bad Gateway" })
      sqlite.prepare("UPDATE hub_runtime SET value = '1' WHERE key = 'telegram.enabled'").run()
      await startTelegramIfEnabled(retrying)
      await retrying.stop()
      await new Promise((resolve) => setTimeout(resolve, 120))
      expect(retrying.status().running).toBe(false)
    } finally { await retrying.shutdown() }
  })
})
