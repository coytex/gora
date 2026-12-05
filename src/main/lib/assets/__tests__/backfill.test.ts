/**
 * One-time asset backfill (server-runtime slice S15) on a temp profile and an
 * in-memory node:sqlite database: files inside the profile are moved into the
 * assets root, files outside it become external references (never copied),
 * missing files are left alone, originals are logged and the pass is idempotent.
 */
// @ts-expect-error Node 24 runtime has node:sqlite, the bundled types predate it.
import { DatabaseSync } from "node:sqlite"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { ASSET_BACKFILL_FLAG, runAssetBackfill } from "../backfill"
import { parseAssetUrl } from "../ids"

const T0 = 1_800_000_000_000
const MIGRATION = readFileSync("drizzle/0041_assets.sql", "utf8").split("--> statement-breakpoint")

let profile: string
let outside: string
let sqlite: InstanceType<typeof DatabaseSync>

function file(path: string, content: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

function run(now = T0) {
  return runAssetBackfill({ sqlite, profileRoot: profile, assetsRoot: join(profile, "data", "assets"), now: () => now, log: () => {} })
}

beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), "gora-backfill-profile-"))
  outside = mkdtempSync(join(tmpdir(), "gora-backfill-outside-"))
  sqlite = new DatabaseSync(":memory:")
  sqlite.exec(`
    CREATE TABLE hub_runtime(key text primary key, value text);
    CREATE TABLE diary_entries(id text primary key, attachments text default '[]');
    CREATE TABLE space_sources(id text primary key, space_id text not null, name text not null, kind text not null,
      mime_type text not null default 'application/octet-stream', size integer not null default 0, url text, local_path text,
      content_text text, extraction_status text not null, deleted_at integer, created_at integer not null, updated_at integer not null);
    CREATE TABLE projects(id text primary key, name text, path text, icon_path text);`)
  for (const statement of MIGRATION) sqlite.exec(statement)
})

afterEach(() => {
  sqlite.close()
  rmSync(profile, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

describe("runAssetBackfill", () => {
  it("moves profile files into assets, records external references without copying, leaves missing files alone and logs originals", () => {
    const inside = file(join(profile, "diary-media", "e1", "abc-photo.png"), "photo")
    const external = file(join(outside, "clip.mp4"), "clip")
    const missing = join(profile, "diary-media", "e1", "gone.mp3")
    const attachments = [
      { id: "a1", url: pathToFileURL(inside).href, type: "image", name: "photo.png", size: 5 },
      { id: "a2", url: pathToFileURL(external).href, type: "video", name: "clip.mp4", size: 4 },
      { id: "a3", url: pathToFileURL(missing).href, type: "audio", name: "gone.mp3", size: 0 },
      { id: "a4", url: "gora-asset://alreadyportable01", type: "file", name: "x", size: 1 },
    ]
    sqlite.prepare("INSERT INTO diary_entries(id, attachments) VALUES (?, ?)").run("e1", JSON.stringify(attachments))
    const sourceFile = file(join(profile, "space-sources", "scope", "s1", "notes.txt"), "notes")
    sqlite
      .prepare(
        "INSERT INTO space_sources(id, space_id, name, kind, mime_type, size, local_path, extraction_status, created_at, updated_at) " +
          "VALUES ('s1', 'sp', 'notes.txt', 'file', 'text/plain', 5, ?, 'text', 1, 1)",
      )
      .run(sourceFile)
    const icon = file(join(profile, "project-icons", "p1.png"), "icon")
    sqlite.prepare("INSERT INTO projects(id, name, path, icon_path) VALUES ('p1', 'P', '/tmp/p', ?)").run(icon)

    expect(run()).toEqual({ ran: true, converted: 3, external: 1, missing: 1, failed: 0 })

    const stored = JSON.parse(
      (sqlite.prepare("SELECT attachments FROM diary_entries WHERE id = 'e1'").get() as { attachments: string }).attachments,
    ) as Array<{ id: string; url: string }>
    expect(stored.map((a) => a.id)).toEqual(["a1", "a2", "a3", "a4"])

    const photoId = parseAssetUrl(stored[0]!.url)!
    expect(photoId).toBeTruthy()
    expect(sqlite.prepare("SELECT * FROM assets WHERE id = ?").get(photoId)).toMatchObject({
      kind: "diary-attachment",
      owner_type: "diary-entry",
      owner_id: "e1",
      name: "photo.png",
      mime: "image/png",
      size: 5,
      sha256: null,
      relative_path: `diary-attachment/${photoId}/photo.png`,
      external_path: null,
      created_at: T0,
    })
    expect(readFileSync(join(profile, "data", "assets", "diary-attachment", photoId, "photo.png"), "utf8")).toBe("photo")
    expect(existsSync(inside)).toBe(false)

    const clipId = parseAssetUrl(stored[1]!.url)!
    expect(sqlite.prepare("SELECT * FROM assets WHERE id = ?").get(clipId)).toMatchObject({
      kind: "diary-attachment",
      relative_path: null,
      external_path: external,
      size: 4,
    })
    expect(readFileSync(external, "utf8")).toBe("clip")
    expect(existsSync(join(profile, "data", "assets", "diary-attachment", clipId))).toBe(false)

    expect(stored[2]!.url).toBe(pathToFileURL(missing).href)
    expect(stored[3]!.url).toBe("gora-asset://alreadyportable01")

    const source = sqlite.prepare("SELECT asset_id, local_path FROM space_sources WHERE id = 's1'").get() as {
      asset_id: string
      local_path: string
    }
    expect(source.asset_id).toBeTruthy()
    expect(source.local_path).toBe(join(profile, "data", "assets", "space-source", source.asset_id, "notes.txt"))
    expect(readFileSync(source.local_path, "utf8")).toBe("notes")
    expect(existsSync(sourceFile)).toBe(false)

    const project = sqlite.prepare("SELECT icon_asset_id, icon_path FROM projects WHERE id = 'p1'").get() as {
      icon_asset_id: string
      icon_path: string
    }
    expect(project.icon_asset_id).toBeTruthy()
    expect(project.icon_path).toBe(join(profile, "data", "assets", "project-icon", project.icon_asset_id, "p1.png"))
    expect(readFileSync(project.icon_path, "utf8")).toBe("icon")

    const log = sqlite
      .prepare("SELECT asset_id, source_table, source_id, source_field, original_value, outcome FROM asset_backfill_log ORDER BY id")
      .all()
    expect(log).toEqual([
      { asset_id: photoId, source_table: "diary_entries", source_id: "e1", source_field: "attachments.url", original_value: pathToFileURL(inside).href, outcome: "converted" },
      { asset_id: clipId, source_table: "diary_entries", source_id: "e1", source_field: "attachments.url", original_value: pathToFileURL(external).href, outcome: "external" },
      { asset_id: null, source_table: "diary_entries", source_id: "e1", source_field: "attachments.url", original_value: pathToFileURL(missing).href, outcome: "missing" },
      { asset_id: source.asset_id, source_table: "space_sources", source_id: "s1", source_field: "local_path", original_value: sourceFile, outcome: "converted" },
      { asset_id: project.icon_asset_id, source_table: "projects", source_id: "p1", source_field: "icon_path", original_value: icon, outcome: "converted" },
    ])
    expect(sqlite.prepare("SELECT value FROM hub_runtime WHERE key = ?").get(ASSET_BACKFILL_FLAG)).toBeTruthy()

    // Idempotent: the flag short-circuits, and without the flag nothing is left to convert.
    expect(run()).toEqual({ ran: false, converted: 0, external: 0, missing: 0, failed: 0 })
    sqlite.prepare("DELETE FROM hub_runtime WHERE key = ?").run(ASSET_BACKFILL_FLAG)
    expect(run()).toMatchObject({ ran: true, converted: 0, external: 0, failed: 0 })
    expect((sqlite.prepare("SELECT COUNT(*) AS c FROM assets").get() as { c: number }).c).toBe(4)
    expect(JSON.parse((sqlite.prepare("SELECT attachments FROM diary_entries WHERE id = 'e1'").get() as { attachments: string }).attachments)).toEqual(stored)
  })

  it("does nothing on a database that predates the assets tables", () => {
    const legacy = new DatabaseSync(":memory:")
    legacy.exec("CREATE TABLE hub_runtime(key text primary key, value text); CREATE TABLE diary_entries(id text primary key, attachments text)")
    expect(runAssetBackfill({ sqlite: legacy, profileRoot: profile, assetsRoot: join(profile, "data", "assets"), log: () => {} })).toEqual({
      ran: false,
      converted: 0,
      external: 0,
      missing: 0,
      failed: 0,
    })
    legacy.close()
  })

  it("keeps the flag unset when a conversion fails so the next start retries the rest", () => {
    const inside = file(join(profile, "diary-media", "e2", "ok.png"), "ok")
    sqlite
      .prepare("INSERT INTO diary_entries(id, attachments) VALUES (?, ?)")
      .run("e2", JSON.stringify([{ id: "a", url: pathToFileURL(inside).href, type: "image", name: "ok.png", size: 2 }]))
    // A broken log table makes the database half of the conversion fail → counted as failed, nothing committed.
    sqlite.exec("DROP TABLE asset_backfill_log; CREATE TABLE asset_backfill_log(id integer primary key, nope text not null)")
    const summary = run()
    expect(summary).toMatchObject({ ran: true, converted: 0, external: 0, failed: 1 })
    expect(sqlite.prepare("SELECT value FROM hub_runtime WHERE key = ?").get(ASSET_BACKFILL_FLAG)).toBeUndefined()
    // The failed move was rolled back: the file is back where it was and no asset row exists.
    expect(readFileSync(inside, "utf8")).toBe("ok")
    expect((sqlite.prepare("SELECT COUNT(*) AS c FROM assets").get() as { c: number }).c).toBe(0)
  })
})
