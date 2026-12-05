import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { sql } from "drizzle-orm"
// @ts-expect-error Node 24 runtime has node:sqlite, the bundled types predate it.
import { DatabaseSync } from "node:sqlite"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as schema from "../../db/schema"
import { getAssetStore, parseAssetUrl } from "../../assets/service"
import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"
const context = vi.hoisted(() => ({ db: null as any, sqlite: null as any, root: "" }))
vi.mock("../../db", () => ({ getDatabase: () => context.db, getLocalDatabasePath: () => context.root + "/test.db", unicodeLikeSql: (column: any, pattern: string) => sql`lower(${column}) LIKE ${pattern.toLowerCase()}` }))
vi.mock("electron", () => ({ dialog: {}, BrowserWindow: {} }))
vi.mock("../broadcast", () => ({ broadcastLifeChanged: vi.fn() }))
import { saveVideoDiary } from "../video-diary"
import { diaryDraftScope } from "../diary-workspace"
const bytes = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from("synthetic recorder fixture")])
const input = () => ({ operationId: "a3f17314-9bd8-4b22-9b86-9a724c94d851", draftScope: diaryDraftScope(), spaceId: "diary-default", title: "Видео", base64: bytes.toString("base64"), mimeType: "video/webm", durationSeconds: 2 })
beforeEach(() => {
  context.root = mkdtempSync(join(tmpdir(), "gora-video-test-"))
  installRuntime(createTestRuntime({ profileRoot: context.root }))
  const sqlite = context.sqlite = new DatabaseSync(":memory:")
  sqlite.exec(`CREATE TABLE diary_entries(id text primary key,title text not null,content text not null default '',content_html text,folder_id text,is_pinned integer default 0,is_favorite integer default 0,mood integer,mood_energy integer,mood_stress integer,attachments text default '[]',ai_can_edit integer default 1,created_at integer,updated_at integer);CREATE TABLE diary_folders(id text primary key,name text,icon text,parent_id text,position integer default 0,hidden_from_list integer default 0,created_at integer,updated_at integer);CREATE TABLE chats(id text primary key);`)
  sqlite.exec(readFileSync("drizzle/0034_diary_markdown_spaces.sql", "utf8"))
  sqlite.exec(readFileSync("drizzle/0068_spaces_identity.sql", "utf8").replaceAll("--> statement-breakpoint", ""))
  // S15: attachments are assets; this fixture has no space_sources/projects tables, so only the asset tables apply.
  for (const statement of readFileSync("drizzle/0041_assets.sql", "utf8").split("--> statement-breakpoint")) if (!statement.includes("ALTER TABLE")) sqlite.exec(statement)
  const adapter ={ prepare: (query: string) => { const statement = sqlite.prepare(query); return { run: (...args: any[]) => statement.run(...args), get: (...args: any[]) => statement.get(...args), all: (...args: any[]) => statement.all(...args), raw: () => ({ all: (...args: any[]) => { statement.setReturnArrays(true); return statement.all(...args) }, get: (...args: any[]) => { statement.setReturnArrays(true); return statement.get(...args) } }) } }, transaction: (fn: any) => { const run = (...args: any[]) => { sqlite.exec("SAVEPOINT video_test"); try { const result = fn(...args); sqlite.exec("RELEASE video_test"); return result } catch (error) { sqlite.exec("ROLLBACK TO video_test; RELEASE video_test"); throw error } }; return Object.assign(run, { deferred: run, immediate: run, exclusive: run }) } }
  context.db = drizzle(adapter as any, { schema })
})
afterEach(() => { context.sqlite?.close(); rmSync(context.root, { recursive: true, force: true }) })
it("persists exact video bytes and one real entry, including an idempotent retry", () => {
  const result = saveVideoDiary(input())
  const row = context.db.select().from(schema.diaryEntries).get()
  const attachment = JSON.parse(row.attachments)[0]
  expect(row.spaceId).toBe("diary-default")
  expect(attachment.type).toBe("video")
  expect(attachment.url).toBe(`gora-asset://${attachment.id}`)
  expect(readFileSync(getAssetStore().resolveFile(parseAssetUrl(attachment.url)!)!.path)).toEqual(bytes)
  expect(saveVideoDiary(input())).toEqual(result)
  expect(context.db.select().from(schema.diaryEntries).all()).toHaveLength(1)
  expect(() => saveVideoDiary({ ...input(), title: "Changed" })).toThrow("already")
})
it("rejects malformed data, unsupported containers and nonexistent spaces without creating entries", () => {
  for (const base64 of ["", "@@@=", Buffer.from("not a video").toString("base64")]) expect(() => saveVideoDiary({ ...input(), base64 })).toThrow()
  expect(() => saveVideoDiary({ ...input(), mimeType: "text/html" })).toThrow()
  expect(() => saveVideoDiary({ ...input(), durationSeconds: 9999 })).toThrow()
  expect(() => saveVideoDiary({ ...input(), spaceId: "missing" })).toThrow()
  expect(context.db.select().from(schema.diaryEntries).all()).toHaveLength(0)
})
it("rolls back the new entry when media storage fails and permits a real retry", () => {
  // S15: attachments land under <profile>/data/assets; a file at <profile>/data blocks that directory.
  const blocked = join(context.root, "data")
  writeFileSync(blocked, "fixture blocks directory creation")
  expect(() => saveVideoDiary(input())).toThrow()
  expect(context.db.select().from(schema.diaryEntries).all()).toHaveLength(0)
  rmSync(blocked)
  expect(saveVideoDiary(input()).entryId).toBeTruthy()
})

