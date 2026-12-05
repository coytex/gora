/**
 * Migration 0071 (members), design §9 «Миграция без изменения поведения». A database is migrated through the real
 * chain up to 0069, filled with rows shaped like a real owner's (several projects, one of them private, an owner
 * Mac, an owner phone, a view-only phone, a custom-role tablet, a revoked device, Telegram accounts, a board with
 * «me»), then migrated to the end. Nothing here touches a production database: the fixture is built in memory.
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs run src/main/lib/db/__tests__/members-migration.test.ts
 */
import Database from "better-sqlite3"
import { migrateDatabase } from "../migrate"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { DeviceRegistry } from "../../../../server/auth"
import { MemberStore } from "../../../../server/members"
import { effectiveDeviceRole } from "../../../../shared/members"
import { permissionsOf } from "../../../../shared/device-roles"

type JournalEntry = { idx: number; when: number; tag: string; breakpoints: boolean }

const migrationsRoot = join(resolve(process.cwd()), "drizzle")
const journal = JSON.parse(readFileSync(join(migrationsRoot, "meta/_journal.json"), "utf8")) as { entries: JournalEntry[] }
const MEMBERS_IDX = journal.entries.find((entry) => entry.tag === "0071_members")!.idx
const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function migrateThrough(sqlite: Database.Database, lastIdx: number) {
  const folder = mkdtempSync(join(tmpdir(), "gora-members-slice-"))
  temporaryDirectories.push(folder)
  mkdirSync(join(folder, "meta"), { recursive: true })
  const entries = journal.entries.filter((entry) => entry.idx <= lastIdx)
  writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify({ version: "7", dialect: "sqlite", entries }))
  for (const entry of entries) copyFileSync(join(migrationsRoot, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`))
  migrateDatabase(sqlite, folder)
}

interface Fixture {
  withSelfCard: boolean
  withDevices: boolean
}

/** A realistic profile at schema 0069. */
function buildProfile({ withSelfCard, withDevices }: Fixture): Database.Database {
  const sqlite = new Database(":memory:")
  migrateThrough(sqlite, MEMBERS_IDX - 1)
  const project = sqlite.prepare("INSERT INTO projects (id, name, path, visibility) VALUES (?, ?, ?, ?)")
  project.run("p-shop", "Shop", "/srv/gora/files/workspaces/shop", "normal")
  project.run("p-site", "Landing", "/srv/gora/files/workspaces/landing", "normal")
  project.run("p-bank", "Bank notes", "/srv/gora/files/workspaces/bank", "private")
  project.run("p-home", "Home", "/srv/gora/profile/home", "normal")
  if (withSelfCard) {
    const person = sqlite.prepare("INSERT INTO people (id, name, relationship) VALUES (?, ?, ?)")
    person.run("pe-1", "Мама", "family")
    person.run("pe-me", "  Иван  ", "self")
    person.run("pe-2", "Аня", "friend")
  }
  if (withDevices) {
    const device = sqlite.prepare("INSERT INTO api_devices (id, label, platform, token_hash, created_at, last_seen_at, revoked_at, role, permissions) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    device.run("d-old-revoked", "Old iPad", "ios", "h0", 100, null, 150, "owner", null)
    device.run("d-mac", "Ivan's Mac", "darwin", "h1", 200, 1000, null, "owner", null)
    device.run("d-phone", "Pixel", "android", "h2", 300, 1000, null, "owner", null)
    device.run("d-viewer", "Wall tablet", "android", "h3", 400, 1000, null, "viewer", null)
    device.run("d-custom", "Office PC", "windows", "h4", 500, null, null, "custom", JSON.stringify({ areas: { chats: "full", projects: "read", files: "read", hub: "none" }, fileScope: "projects" }))
  }
  const tg = sqlite.prepare("INSERT INTO telegram_users (user_id, display_name, username, role, paired_at, last_seen_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
  tg.run("111", "Иван", "ivan", "owner", 10, 20, null)
  tg.run("222", "Анна", "anna_k", "member", 11, 21, null)
  tg.run("333", "Борис", null, "viewer", 12, null, null)
  tg.run("444", "", "gone_user", "member", 13, null, 99)
  sqlite.prepare("INSERT INTO boards (id, title) VALUES ('b1', 'Sales')").run()
  const bm = sqlite.prepare("INSERT INTO board_members (id, board_id, member_key, display_name, is_me) VALUES (?, 'b1', ?, ?, ?)")
  // Creating a board already adds its «me» participant (migration 0051): the fixture keeps that row and adds a colleague.
  sqlite.prepare("INSERT OR IGNORE INTO board_members (id, board_id, member_key, display_name, is_me) VALUES ('bm-me', 'b1', 'me', 'Я', 1)").run()
  sqlite.prepare("UPDATE board_members SET id = 'bm-me', is_me = 1 WHERE board_id = 'b1' AND member_key = 'me'").run()
  bm.run("bm-other", "colleague", "Колега", 0)
  return sqlite
}

const rows = <T,>(sqlite: Database.Database, sql: string, ...params: unknown[]) => sqlite.prepare(sql).all(...params) as T[]

describe("migration 0071: members", () => {
  it("creates the owner from the «me» card and links every device, Telegram account and board «me» to them", () => {
    const sqlite = buildProfile({ withSelfCard: true, withDevices: true })
    const before = {
      devices: rows(sqlite, "SELECT id, label, role, permissions, revoked_at FROM api_devices ORDER BY id"),
      projects: rows(sqlite, "SELECT id, name, path, visibility FROM projects ORDER BY id"),
      people: rows(sqlite, "SELECT id, name FROM people ORDER BY id"),
    }
    migrateDatabase(sqlite)

    const owners = rows<{ id: string; name: string; role: string; status: string; kind: string; name_source: string; terminal_enabled: number }>(sqlite, "SELECT * FROM members WHERE role = 'owner'")
    expect(owners).toHaveLength(1)
    expect(owners[0]).toMatchObject({ name: "Иван", status: "active", kind: "staff", name_source: "migration", terminal_enabled: 1 })
    const ownerId = owners[0]!.id
    expect(ownerId).toMatch(/^[0-9a-f]{32}$/)

    // 2. Every device (the revoked one too) belongs to the owner; role and permissions are untouched: the old role is now the device's restriction.
    expect(rows(sqlite, "SELECT id, label, role, permissions, revoked_at FROM api_devices ORDER BY id")).toEqual(before.devices)
    expect(rows<{ member_id: string }>(sqlite, "SELECT DISTINCT member_id FROM api_devices")).toEqual([{ member_id: ownerId }])

    // 3. Every project is «only me»; the private flag stays what it was.
    expect(rows<{ id: string; access: string; visibility: string }>(sqlite, "SELECT id, access, visibility FROM projects ORDER BY id")).toEqual([
      { id: "p-bank", access: "owner", visibility: "private" },
      { id: "p-home", access: "owner", visibility: "normal" },
      { id: "p-shop", access: "owner", visibility: "normal" },
      { id: "p-site", access: "owner", visibility: "normal" },
    ])
    expect(rows(sqlite, "SELECT id, name, path, visibility FROM projects ORDER BY id")).toEqual(before.projects)
    expect(rows(sqlite, "SELECT id, name FROM people ORDER BY id")).toEqual(before.people)

    // 4. Telegram: the owner's account joins the owner; the others become members with today's access.
    const tg = rows<{ user_id: string; role: string; member_id: string; revoked_at: number | null }>(sqlite, "SELECT user_id, role, member_id, revoked_at FROM telegram_users ORDER BY user_id")
    expect(tg.map((row) => [row.user_id, row.role, row.member_id === ownerId ? "owner" : row.member_id])).toEqual([
      ["111", "owner", "owner"],
      ["222", "member", "tg_222"],
      ["333", "viewer", "tg_333"],
      ["444", "member", "tg_444"],
    ])
    const people = rows<{ id: string; name: string; role: string; status: string; terminal_enabled: number; created_at: number; disabled_at: number | null }>(sqlite, "SELECT * FROM members WHERE id LIKE 'tg_%' ORDER BY id")
    expect(people.map(({ id, name, role, status, terminal_enabled }) => ({ id, name, role, status, terminal_enabled }))).toEqual([
      { id: "tg_222", name: "Анна", role: "member", status: "active", terminal_enabled: 0 },
      { id: "tg_333", name: "Борис", role: "observer", status: "active", terminal_enabled: 0 },
      { id: "tg_444", name: "gone_user", role: "member", status: "disabled", terminal_enabled: 0 },
    ])
    expect(people[2]).toMatchObject({ created_at: 13, disabled_at: 99 })

    // 5. «Me» on boards is the owner; other participants stay free text.
    expect(rows(sqlite, "SELECT id, member_id FROM board_members ORDER BY id")).toEqual([
      { id: "bm-me", member_id: ownerId },
      { id: "bm-other", member_id: null },
    ])
    sqlite.close()
  })

  it("keeps the behaviour of every existing device: the owner devices stay unrestricted, the restricted ones stay restricted", () => {
    const sqlite = buildProfile({ withSelfCard: true, withDevices: true })
    migrateDatabase(sqlite)
    const registry = new DeviceRegistry({ sqlite })
    expect(registry.roleOf("d-mac")).toEqual({ preset: "owner" })
    expect(registry.roleOf("d-phone")).toEqual({ preset: "owner" })
    expect(registry.roleOf("d-viewer")).toEqual({ preset: "viewer" })
    expect(registry.roleOf("d-old-revoked")).toBeNull()
    // A custom role that listed `hub` before the `personal` area existed keeps its rights through the new area.
    const custom = registry.roleOf("d-custom")!
    expect(permissionsOf(custom).areas).toMatchObject({ chats: "full", projects: "read", personal: "none", team: "none", hub: "none" })
    expect(registry.memberOf("d-mac")).toMatchObject({ role: "owner" })
    sqlite.close()
  })

  it("takes the owner's name from the first owner device when there is no «me» card, and leaves it empty when nothing says", () => {
    const noCard = buildProfile({ withSelfCard: false, withDevices: true })
    migrateDatabase(noCard)
    expect(rows(noCard, "SELECT name FROM members WHERE role = 'owner'")).toEqual([{ name: "Ivan's Mac" }])
    noCard.close()

    const nothing = buildProfile({ withSelfCard: false, withDevices: false })
    migrateDatabase(nothing)
    expect(rows(nothing, "SELECT name, name_source FROM members WHERE role = 'owner'")).toEqual([{ name: "", name_source: "migration" }])
    expect(new MemberStore({ sqlite: nothing }).ownerNameMissing()).toBe(true)
    nothing.close()
  })

  it("lets profile.json replace the guessed name once, and never a name somebody typed", () => {
    const sqlite = buildProfile({ withSelfCard: true, withDevices: true })
    migrateDatabase(sqlite)
    const store = new MemberStore({ sqlite })
    expect(store.reconcileOwnerName("  Ivan Petrov ")).toBe(true)
    expect(store.owner()).toMatchObject({ name: "Ivan Petrov", nameSource: "profile" })
    // A second profile name no longer replaces it (the source is now «profile»), and a typed name is final.
    expect(store.reconcileOwnerName("someone else")).toBe(false)
    store.update(store.owner()!.id, { name: "Иван П." }, null)
    expect(store.reconcileOwnerName("Ivan Petrov")).toBe(false)
    expect(store.owner()!.name).toBe("Иван П.")
    expect(store.reconcileOwnerName("")).toBe(false)
    sqlite.close()
  })

  it("counts the migrated people for the licence and flags Telegram's broad access for the owner banner", () => {
    const sqlite = buildProfile({ withSelfCard: true, withDevices: true })
    migrateDatabase(sqlite)
    const store = new MemberStore({ sqlite })
    // Owner + Анна + Борис are active; the revoked Telegram user is disabled and does not count.
    expect(store.license()).toEqual({ staff: 3, free: 5, overLimit: false })
    expect(store.telegramBroadAccess()).toEqual({ count: 2, dismissed: false })
    store.dismissTelegramBanner()
    expect(store.telegramBroadAccess().dismissed).toBe(true)
    sqlite.close()
  })

  it("is forward-only and runs once: migrating again changes nothing, and a fresh database ends with the same shapes", () => {
    const sqlite = buildProfile({ withSelfCard: true, withDevices: true })
    migrateDatabase(sqlite)
    const snapshot = JSON.stringify(rows(sqlite, "SELECT * FROM members ORDER BY id"))
    migrateDatabase(sqlite)
    expect(JSON.stringify(rows(sqlite, "SELECT * FROM members ORDER BY id"))).toBe(snapshot)

    const fresh = new Database(":memory:")
    migrateDatabase(fresh)
    // A profile with no owner device and no rows: one owner member, no devices, no projects.
    expect(rows(fresh, "SELECT role, name, status FROM members")).toEqual([{ role: "owner", name: "", status: "active" }])
    const shape = (db: Database.Database) => rows<{ name: string }>(db, "SELECT name FROM pragma_table_info('members') ORDER BY cid").map((column) => column.name)
    expect(shape(sqlite)).toEqual(shape(fresh))
    expect(rows<{ name: string }>(fresh, "SELECT name FROM pragma_table_info('invites')").map((column) => column.name)).toContain("code_hash")
    sqlite.close()
    fresh.close()
  })

  it("never stores an invite code, only its hash, and effective roles close the personal areas", () => {
    const sqlite = buildProfile({ withSelfCard: true, withDevices: true })
    migrateDatabase(sqlite)
    const store = new MemberStore({ sqlite })
    const { code, invite } = store.createInvite({ name: "Анна", role: "member", createdBy: store.owner()!.id })
    const stored = JSON.stringify(rows(sqlite, "SELECT * FROM invites"))
    expect(stored).not.toContain(code)
    expect(rows<{ code_hash: string }>(sqlite, "SELECT code_hash FROM invites WHERE id = ?", invite.id)[0]!.code_hash).toMatch(/^[0-9a-f]{64}$/)
    const role = effectiveDeviceRole({ role: "member", terminalEnabled: false }, { preset: "owner" })
    expect(permissionsOf(role).areas).toMatchObject({ chats: "full", projects: "full", files: "full", terminal: "none", personal: "none", team: "none", hub: "none", settings: "none", devices: "none", mac: "none", vault: "none" })
    sqlite.close()
  })
})
