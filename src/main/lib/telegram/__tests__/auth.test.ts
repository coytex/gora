/** Pairing, lockout, the role matrix, the group allow-list and the rate limiter. Needs Electron's Node (better-sqlite3). */
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { beforeEach, describe, expect, it } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import * as schema from "../../db/schema"
import { PAIRING_CODE_LENGTH, PAIRING_TTL_MS, RateLimiter, TelegramAuth } from "../auth"
import { TelegramStore } from "../store"
import { checkTelegramAction, TELEGRAM_ACTIONS, TELEGRAM_ROLES, type TelegramAction } from "../../../../shared/telegram"
import { boundKv, SKIP } from "./harness"

describe("the role matrix (checkTelegramAction)", () => {
  const allowed = (role: "owner" | "member" | "viewer") => (Object.keys(TELEGRAM_ACTIONS) as TelegramAction[]).filter((action) => checkTelegramAction(role, action)).sort()

  it("viewer only looks; member works with agents and projects; owner also runs the chat and answers high-risk questions", () => {
    expect(allowed("viewer")).toEqual(["help", "projects", "queue", "status", "tasks"])
    expect(allowed("member")).toEqual(["agent", "answer", "ask", "bind.agent", "bind.project", "help", "new", "projects", "queue", "status", "stop", "task", "tasks", "unbind"])
    expect(allowed("owner")).toEqual((Object.keys(TELEGRAM_ACTIONS) as string[]).sort())
  })

  it("keeps group settings, the hub, stopping others and high-risk answers with the owner", () => {
    for (const action of ["allow", "mode", "bind.group", "bind.hub", "use.hub", "stop.any", "answer.high"] as const) {
      expect(checkTelegramAction("owner", action), action).toBe(true)
      expect(checkTelegramAction("member", action), action).toBe(false)
      expect(checkTelegramAction("viewer", action), action).toBe(false)
    }
  })

  it("refuses no role, an unknown role and an unknown action", () => {
    expect(checkTelegramAction(null, "help")).toBe(false)
    expect(checkTelegramAction("admin" as never, "help")).toBe(false)
    expect(checkTelegramAction("owner", "format-disk" as never)).toBe(false)
    expect(TELEGRAM_ROLES).toEqual(["owner", "member", "viewer"])
  })
})

describe("RateLimiter", () => {
  it("allows the limit per window, tells once per window, and forgets after it", () => {
    let now = 0
    const limiter = new RateLimiter(() => now)
    expect([1, 2, 3].map(() => limiter.take("u", 3))).toEqual([{ ok: true, notify: false }, { ok: true, notify: false }, { ok: true, notify: false }])
    expect(limiter.take("u", 3)).toEqual({ ok: false, notify: true })
    expect(limiter.take("u", 3)).toEqual({ ok: false, notify: false })
    expect(limiter.take("other", 3).ok).toBe(true)
    now = 61_000
    expect(limiter.take("u", 3)).toEqual({ ok: true, notify: false })
  })
})

describe.skipIf(SKIP)("TelegramAuth and TelegramStore", () => {
  let sqlite: Database.Database
  let store: TelegramStore
  let auth: TelegramAuth
  let clock = 0
  const kv = () => boundKv(sqlite)
  const who = (id: string) => ({ userId: id, displayName: `U${id}`, username: null })

  beforeEach(() => {
    sqlite = new Database(":memory:")
    migrateDatabase(drizzle(sqlite, { schema }) as never, REPO_MIGRATIONS_DIR)
    store = new TelegramStore(sqlite)
    clock = 1_000_000
    auth = new TelegramAuth(store, { kv: kv(), now: () => clock })
  })

  it("links a user paired after the migration to a member (owner to the owner member)", () => {
    const ownerMember = (sqlite.prepare("SELECT id FROM members WHERE role = 'owner'").get() as { id: string }).id
    const link = (id: string) => (sqlite.prepare("SELECT member_id FROM telegram_users WHERE user_id = ?").get(id) as { member_id: string | null }).member_id
    store.pairUser({ userId: "10", displayName: "Boss", username: null, role: "owner", now: 5 })
    store.pairUser({ userId: "11", displayName: "Anna", username: null, role: "member", now: 5 })
    store.pairUser({ userId: "12", displayName: "", username: "vik", role: "viewer", now: 5 })
    expect(link("10")).toBe(ownerMember)
    expect(link("11")).toBe("tg_11")
    expect(link("12")).toBe("tg_12")
    expect(sqlite.prepare("SELECT name, role, status FROM members WHERE id IN ('tg_11','tg_12') ORDER BY id").all()).toEqual([
      { name: "Anna", role: "member", status: "active" }, { name: "vik", role: "observer", status: "active" },
    ])
    store.pairUser({ userId: "11", displayName: "Anna B", username: null, role: "member", now: 6 })
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM members WHERE id = 'tg_11'").get()).toEqual({ n: 1 })
  })

  it("issues an 8-character code, stores only its hash, and burns it on first use", () => {
    const { code, role } = auth.issuePairing("member")
    expect(code).toMatch(new RegExp(`^[A-HJ-NP-Z2-9]{${PAIRING_CODE_LENGTH}}$`))
    expect(role).toBe("member")
    expect(JSON.stringify(sqlite.prepare("SELECT * FROM hub_runtime").all())).not.toContain(code)
    expect(auth.pendingPairing()).toEqual({ role: "member", expiresAt: clock + PAIRING_TTL_MS })
    const first = auth.redeem(who("1"), code.toLowerCase())
    expect(first.ok && first.user.role).toBe("member")
    expect(auth.redeem(who("2"), code)).toEqual({ ok: false, reason: "none" })
    expect(auth.pendingPairing()).toBeNull()
    expect(store.getUser("2")).toBeNull()
  })

  it("expires after 10 minutes and a new code replaces the pending one", () => {
    const old = auth.issuePairing("viewer")
    const fresh = auth.issuePairing("owner")
    expect(auth.redeem(who("1"), old.code)).toEqual({ ok: false, reason: "invalid" })
    clock += PAIRING_TTL_MS + 1
    expect(auth.redeem(who("1"), fresh.code)).toEqual({ ok: false, reason: "expired" })
    expect(auth.pendingPairing()).toBeNull()
  })

  it("locks a user out after five failures for fifteen minutes, others stay unaffected", () => {
    const { code } = auth.issuePairing("member")
    for (let i = 0; i < 5; i++) expect(auth.redeem(who("1"), "NOPE0000")).toMatchObject({ ok: false })
    expect(auth.redeem(who("1"), code)).toEqual({ ok: false, reason: "locked" })
    expect(auth.redeem(who("2"), code).ok).toBe(true)
    clock += 14 * 60_000
    const again = auth.issuePairing("member")
    expect(auth.redeem(who("1"), again.code)).toEqual({ ok: false, reason: "locked" })
    clock += 2 * 60_000
    const later = auth.issuePairing("member")
    expect(auth.redeem(who("1"), later.code).ok).toBe(true)
  })

  it("locks pairing for everyone after 25 failures across users", () => {
    const { code } = auth.issuePairing("member")
    for (let i = 0; i < 25; i++) auth.redeem(who(String(100 + i)), "NOPE0000")
    expect(auth.redeem(who("1"), code)).toEqual({ ok: false, reason: "locked" })
  })

  it("default deny: a user is served only while a row exists; removal revokes, re-pairing restores", () => {
    expect(auth.userFor("1")).toBeNull()
    expect(auth.can(auth.userFor("1"), "help")).toBe(false)
    auth.redeem(who("1"), auth.issuePairing("member").code)
    expect(auth.can(auth.userFor("1"), "ask")).toBe(true)
    expect(store.setUserRole("1", "viewer")).toBe(true)
    expect(auth.can(auth.userFor("1"), "ask")).toBe(false)
    expect(store.removeUser("1", clock)).toBe(true)
    expect(auth.userFor("1")).toBeNull()
    auth.redeem(who("1"), auth.issuePairing("owner").code)
    expect(auth.userFor("1")?.role).toBe("owner")
  })

  it("keeps the group allow-list and mode on the group, the binding per topic with the group's as fallback", () => {
    const now = clock
    const group = store.upsertChat({ chatId: -100, topicId: null, title: "Team", kind: "supergroup", now })
    expect(group).toMatchObject({ allowed: false, mode: "mention" })
    const topic = store.upsertChat({ chatId: -100, topicId: 7, title: "Team", kind: "supergroup", now })
    expect(topic.chatKey).toBe("-100:7")
    expect(store.getChat("-100")!.allowed).toBe(false)
    expect(store.setChatAllowed("-100", true)).toBe(true)
    expect(store.getChat("-100")!.allowed).toBe(true)
    // A private chat is not an allow-list matter.
    store.upsertChat({ chatId: 5, topicId: null, title: "Анна", kind: "private", now })
    expect(store.getChat("5")!.allowed).toBe(true)
    expect(store.setChatAllowed("5", false)).toBe(false)
    store.setBinding({ chatKey: "-100", kind: "project", targetId: "p1", subChatId: null, projectId: "p1", updatedBy: "1", now })
    expect(store.getBinding("-100:7")).toMatchObject({ targetId: "p1" })
    store.setBinding({ chatKey: "-100:7", kind: "agent", targetId: "writer", subChatId: "s9", projectId: null, updatedBy: "1", now })
    expect(store.getBinding("-100:7")).toMatchObject({ kind: "agent", subChatId: "s9" })
    expect(store.getBinding("-100:8")).toMatchObject({ kind: "project" })
    expect(store.removeBinding("-100:7")).toBe(true)
  })

  it("logs actions, newest first, and trims the log", () => {
    for (let i = 0; i < 3; i++) store.audit({ ts: i, userId: "1", chatKey: "5", action: `a${i}`, ok: i !== 1 })
    expect(store.lastAudit(2).map((row) => [row.action, row.ok])).toEqual([["a2", true], ["a1", false]])
  })
})
