/**
 * Everything a gateway test needs: an in-memory profile database with the real migrations, the mock Bot API, a fake
 * Gora (scripted engine) and the real gateway wired to them over HTTP on an ephemeral port.
 */
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import * as schema from "../../db/schema"
import * as kvModule from "../../db/kv"
import { TelegramAuth } from "../auth"
import { TelegramGateway } from "../gateway"
import { TelegramStore } from "../store"
import type { TelegramRole } from "../../../../shared/telegram"
import { FakePort } from "./fake-port"
import { BOT_USER, FAKE_TOKEN, MockTelegramBotApi } from "./mock-bot-api"

export interface Harness {
  mock: MockTelegramBotApi
  port: FakePort
  gateway: TelegramGateway
  store: TelegramStore
  auth: TelegramAuth
  kv: ReturnType<typeof boundKv>
  sqlite: Database.Database
  clock: { now: number }
  /** Pair a Telegram user with a role through the real /start flow. */
  pair(userId: number, role: TelegramRole, name?: string): Promise<void>
  /** Allow a group the way an owner does it: /allow in the group. */
  allowGroup(chatId: number, ownerId: number): Promise<void>
  close(): Promise<void>
}

export function boundKv(sqlite: Database.Database) {
  return {
    get: (key: string) => kvModule.get(key, sqlite),
    set: (key: string, value: string | null) => kvModule.set(key, value, sqlite),
    remove: (key: string) => kvModule.remove(key, sqlite),
    getJson: <T>(key: string) => kvModule.getJson<T>(key, sqlite),
    setJson: (key: string, value: unknown) => kvModule.setJson(key, value, sqlite),
    listPrefix: (prefix: string, options?: { order?: "asc" | "desc"; limit?: number }) => kvModule.listPrefix(prefix, options, sqlite),
  }
}

export async function createHarness(options: { port?: FakePort; fetchImpl?: typeof fetch; botOptions?: Record<string, unknown>; webhook?: { url: string; secretPath: string; secretToken: string } } = {}): Promise<Harness> {
  const sqlite = new Database(":memory:")
  migrateDatabase(drizzle(sqlite, { schema }) as never, REPO_MIGRATIONS_DIR)
  const mock = new MockTelegramBotApi()
  const baseUrl = await mock.start()
  const port = options.port ?? new FakePort()
  const clock = { now: Date.now() }
  const kv = boundKv(sqlite)
  const store = new TelegramStore(sqlite)
  const auth = new TelegramAuth(store, { kv, now: () => clock.now })
  const gateway = new TelegramGateway({
    store, auth, port, kv,
    config: { token: FAKE_TOKEN, baseUrl, pollTimeoutSeconds: 1, webhook: options.webhook ?? null, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) },
    botOptions: { drafts: false, editIntervalMs: 15, gapMs: () => 0, ownerLocale: () => "ru", now: () => clock.now, ...options.botOptions },
    sleep: async () => undefined,
  })
  await gateway.start()
  const harness: Harness = {
    mock, port, gateway, store, auth, kv, sqlite, clock,
    async pair(userId, role, name = `User${userId}`) {
      const { code } = auth.issuePairing(role)
      const before = mock.sent(userId).length
      mock.say({ chatId: userId, from: { id: userId, name }, text: `/start ${code}` })
      await mock.waitFor(() => mock.sent(userId).length > before, 4000, `pairing of ${userId}`)
    },
    async allowGroup(chatId, ownerId) {
      const before = mock.sent(chatId).length
      mock.say({ chatId, from: { id: ownerId }, text: "/allow", type: "supergroup" })
      await mock.waitFor(() => mock.sent(chatId).length > before, 15000, "group allowed")
    },
    async close() {
      await gateway.stop()
      await mock.stop()
      sqlite.close()
    },
  }
  return harness
}

export const BOT_TAG = `@${BOT_USER.username}`
export const SKIP = !process.versions.electron
