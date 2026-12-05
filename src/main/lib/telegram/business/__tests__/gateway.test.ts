/** The business feature wired into the real gateway over HTTP: updates are asked for, routed, answered through the connection. */
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../../db/migrate"
import * as schema from "../../../db/schema"
import { TelegramAuth } from "../../auth"
import { TelegramGateway } from "../../gateway"
import { TelegramStore } from "../../store"
import { boundKv, SKIP } from "../../__tests__/harness"
import { FakePort } from "../../__tests__/fake-port"
import { FAKE_TOKEN, MockTelegramBotApi } from "../../__tests__/mock-bot-api"
import { BusinessService } from "../service"
import { BusinessStore } from "../store"
import type { BusinessLlm } from "../llm"

const OWNER = 100

describe.skipIf(SKIP)("business through the gateway", () => {
  let mock: MockTelegramBotApi
  let gateway: TelegramGateway
  let sqlite: Database.Database
  let service: BusinessService
  let asked: string[]

  beforeEach(async () => {
    sqlite = new Database(":memory:")
    migrateDatabase(drizzle(sqlite, { schema }) as never, REPO_MIGRATIONS_DIR)
    mock = new MockTelegramBotApi()
    const baseUrl = await mock.start()
    const kv = boundKv(sqlite)
    const store = new TelegramStore(sqlite)
    const auth = new TelegramAuth(store, { kv })
    store.pairUser({ userId: String(OWNER), displayName: "Owner", username: null, role: "owner", now: Date.now() })
    asked = []
    const llm: BusinessLlm = { generate: async (input) => { asked.push(input.user); return JSON.stringify({ reply: "Hello from the agent", handover: false, handover_reason: "", lead: null }) }, personaOf: async () => "" }
    service = new BusinessService({ store: new BusinessStore(sqlite), tgStore: store, auth, llm, ownerLocale: () => "ru" })
    gateway = new TelegramGateway({
      store, auth, port: new FakePort(), kv, business: service,
      config: { token: FAKE_TOKEN, baseUrl, pollTimeoutSeconds: 1 }, botOptions: { editIntervalMs: 15, gapMs: () => 0, ownerLocale: () => "ru" }, sleep: async () => undefined,
    })
    await gateway.start()
  })
  afterEach(async () => { await gateway.stop(); await mock.stop(); sqlite.close() })

  it("asks Telegram for the business updates", async () => {
    await mock.waitFor(() => mock.callsOf("getUpdates").length > 0)
    expect(mock.callsOf("getUpdates")[0]!.params.allowed_updates).toEqual(expect.arrayContaining(["business_connection", "business_message", "edited_business_message", "deleted_business_messages"]))
  })

  it("routes a connection, a customer message and /business to the business service, everything else to the bot", async () => {
    mock.pushUpdate({ business_connection: { id: "bc", user: { id: OWNER, first_name: "Owner" }, user_chat_id: OWNER, rights: { can_reply: true }, is_enabled: true } })
    await mock.waitFor(() => service.store.getConnection("bc") !== null, 4000, "connection stored")
    service.updateSettings("bc", { enabled: true, replyDelaySec: 0, instruction: "Be brief" })
    mock.pushUpdate({ business_message: { message_id: 1, business_connection_id: "bc", from: { id: 555, first_name: "Cust" }, chat: { id: 555, type: "private" }, text: "hello" } })
    await mock.waitFor(() => mock.callsOf("sendMessage").some((call) => call.params.business_connection_id === "bc" && call.params.chat_id === 555), 4000, "agent answer")
    expect(mock.callsOf("sendMessage").find((call) => call.params.business_connection_id === "bc")!.params.text).toBe("Hello from the agent")
    expect(asked).toHaveLength(1)
    // The ordinary bot never saw the business message: no «access denied» to the customer.
    expect(mock.sent(555)).toHaveLength(1)
    mock.say({ chatId: OWNER, from: { id: OWNER }, text: "/business" })
    await mock.waitForMessage(OWNER, (message) => message.text.includes("Чат-боты Telegram Business"))
    mock.say({ chatId: OWNER, from: { id: OWNER }, text: "/help" })
    await mock.waitForMessage(OWNER, (message) => message.text.includes("Gora в Telegram"))
  })

  it("a stranger's /business is just an unknown thing for the ordinary bot, and a stranger's connection is ignored", async () => {
    mock.pushUpdate({ business_connection: { id: "evil", user: { id: 999, first_name: "Eve" }, user_chat_id: 999, rights: { can_reply: true }, is_enabled: true } })
    mock.say({ chatId: 999, from: { id: 999 }, text: "/business" })
    await mock.waitForMessage(999, () => true)
    expect(service.store.getConnection("evil")).toBeNull()
    expect(mock.lastText(999)).not.toContain("Чат-боты Telegram Business")
  })
})
