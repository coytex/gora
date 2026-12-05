/**
 * Migration 0053: the notes vault becomes the diary space «Заметки».
 * A fixture database is migrated through the real chain up to 0052, seeded
 * with notes shaped like the owner's (daily journal note in a folder, an HTML
 * note, a deleted note, markdown specs, a nested folder), then migrated to
 * the end. better-sqlite3 is built for Electron's ABI, so run with:
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs run src/main/lib/db/__tests__/notes-into-diary-migration.test.ts
 */
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase } from "../migrate"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../schema"

type JournalEntry = { idx: number; when: number; tag: string; breakpoints: boolean }

const repositoryRoot = resolve(process.cwd())
const migrationsRoot = join(repositoryRoot, "drizzle")
const journal = JSON.parse(readFileSync(join(migrationsRoot, "meta/_journal.json"), "utf8")) as { entries: JournalEntry[] }
const NOTES_MIGRATION = "0053_notes_into_diary"

let sqlite: Database.Database
let db: ReturnType<typeof drizzle<typeof schema>>
const temporaryDirectories: string[] = []

vi.mock("../index", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, getSqlite: () => sqlite, isDatabaseOpen: () => true }))
vi.mock("../../life/broadcast", () => ({ broadcastLifeChanged: () => {} }))

/** The real chain cut after `lastIdx`, in a scratch migrations folder. */
function migrateThrough(lastIdx: number) {
  const folder = mkdtempSync(join(tmpdir(), "gora-notes-migration-slice-"))
  temporaryDirectories.push(folder)
  mkdirSync(join(folder, "meta"), { recursive: true })
  const entries = journal.entries.filter((entry) => entry.idx <= lastIdx)
  writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify({ version: "7", dialect: "sqlite", entries }))
  for (const entry of entries) copyFileSync(join(migrationsRoot, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`))
  migrateDatabase(db, folder)
}

function applyNotesMigrationAgain() {
  const sql = readFileSync(join(migrationsRoot, `${NOTES_MIGRATION}.sql`), "utf8")
  for (const statement of sql.split("--> statement-breakpoint")) if (statement.trim()) sqlite.exec(statement)
}

// Seconds, like every notes/diary timestamp column (Drizzle "timestamp" mode).
const T = { journal: 1_785_352_550, html: 1_785_352_616, htmlUpdated: 1_785_357_098, deleted: 1_785_357_106, deletedAt: 1_785_357_110, spec: 1_788_022_189, specUpdated: 1_788_022_480, nested: 1_792_208_307, folder: 1_785_353_859 }

/**
 * Migration 0017 seeds the root «Journal» folder itself (random hex id, like
 * the owner's 73655e90…); the fixture reuses it under a fixed id and adds a
 * nested folder. Seeds are in seconds like Drizzle writes them; the nested
 * note is deliberately in milliseconds to exercise the 0053 guard (0032
 * repaired such rows once, 0053 must not trust that).
 */
function seedNotes() {
  sqlite.exec(`
    UPDATE note_folders SET id = 'folder-journal', created_at = ${T.folder}, updated_at = ${T.folder} WHERE name = 'Journal' AND parent_id IS NULL;
    INSERT INTO note_folders (id, name, parent_id, position, created_at, updated_at)
    VALUES ('folder-ideas', 'Ideas', 'folder-journal', 0, ${T.folder + 1}, ${T.folder + 1});
    INSERT INTO notes (id, title, content, category, tags, is_important, created_at, updated_at, content_html, folder_id, deleted_at, is_pinned, mood, mood_energy, mood_stress, note_date)
    VALUES ('note-journal', 'Untitled entry', '', 'journal', '["journal"]', 0, ${T.journal}, ${T.journal}, NULL, 'folder-journal', NULL, 0, 4, NULL, NULL, '2026-07-29'),
           ('note-html', 'привет мир', 'https://www.youtube.com/watch?v=kXwT4Of_Jvk', NULL, '[]', 0, ${T.html}, ${T.htmlUpdated}, '<p><a href="https://www.youtube.com/watch?v=kXwT4Of_Jvk">https://www.youtube.com/watch?v=kXwT4Of_Jvk</a></p>', NULL, NULL, 1, NULL, NULL, NULL, NULL),
           ('note-deleted', 'Untitled', '', 'journal', '["journal"]', 0, ${T.deleted}, ${T.deletedAt}, NULL, 'folder-journal', ${T.deletedAt}, 0, NULL, NULL, NULL, NULL),
           ('note-spec', 'Acme — ТЗ рефералки', '# Acme — Реферальная система\n\n**Статус:** финальный черновик\n\n- пункт один\n- пункт два', NULL, '[]', 1, ${T.spec}, ${T.specUpdated}, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL),
           ('note-nested', 'Идея', 'Заметка во вложенной папке', NULL, '["idea"]', 0, ${T.nested * 1000}, ${T.nested * 1000}, NULL, 'folder-ideas', NULL, 0, NULL, NULL, NULL, NULL);
  `)
}

beforeEach(() => {
  sqlite = new Database(":memory:")
  db = drizzle(sqlite, { schema })
  migrateThrough(52)
  seedNotes()
})
afterEach(() => {
  sqlite.close()
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const rows = <T = Record<string, unknown>>(sql: string) => sqlite.prepare(sql).all() as T[]
const count = (table: string, where = "1") => (sqlite.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE ${where}`).get() as { c: number }).c

describe("0053 notes → diary space «Заметки»", () => {
  it("is journal entry 53 and the journal stays monotonic", () => {
    expect(journal.entries[53]).toMatchObject({ idx: 53, tag: NOTES_MIGRATION })
    for (let i = 1; i < journal.entries.length; i += 1) {
      expect(journal.entries[i]!.idx).toBe(i)
      expect(journal.entries[i]!.when).toBeGreaterThan(journal.entries[i - 1]!.when)
    }
  })

  it("copies every note and folder into the space, preserving ids, bodies, timestamps and the deleted flag", () => {
    migrateDatabase(db, migrationsRoot)

    expect(rows("SELECT id, name, deleted_at FROM content_spaces WHERE id = 'notes-default'")).toEqual([{ id: "notes-default", name: "Заметки", deleted_at: null }])
    const space = sqlite.prepare("SELECT created_at FROM content_spaces WHERE id = 'notes-default'").get() as { created_at: number }
    // Seconds, like 'diary-default' (unixepoch()), not milliseconds.
    expect(space.created_at).toBeLessThan(10_000_000_000)

    expect(rows("SELECT id, name, parent_id, position, space_id, created_at, updated_at, deleted_at, hidden_from_list FROM diary_folders WHERE space_id = 'notes-default' ORDER BY position")).toEqual([
      { id: "folder-journal", name: "Journal", parent_id: null, position: -1, space_id: "notes-default", created_at: T.folder, updated_at: T.folder, deleted_at: null, hidden_from_list: 0 },
      { id: "folder-ideas", name: "Ideas", parent_id: "folder-journal", position: 0, space_id: "notes-default", created_at: T.folder + 1, updated_at: T.folder + 1, deleted_at: null, hidden_from_list: 0 },
    ])

    const pages = rows("SELECT id, title, content, content_html, content_markdown, content_format, folder_id, space_id, is_pinned, is_favorite, mood, created_at, updated_at, deleted_at, revision, attachments, ai_can_edit FROM diary_entries WHERE space_id = 'notes-default' ORDER BY created_at")
    expect(pages.map((page) => page.id)).toEqual(["note-journal", "note-html", "note-deleted", "note-spec", "note-nested"])
    expect(pages[0]).toMatchObject({ title: "Untitled entry", folder_id: "folder-journal", mood: 4, created_at: T.journal, updated_at: T.journal, deleted_at: null })
    expect(pages[1]).toMatchObject({ title: "привет мир", content: "https://www.youtube.com/watch?v=kXwT4Of_Jvk", is_pinned: 1, created_at: T.html, updated_at: T.htmlUpdated, folder_id: null })
    expect(String(pages[1]!.content_html)).toContain("<a href=")
    expect(pages[2]).toMatchObject({ title: "Untitled", deleted_at: T.deletedAt, updated_at: T.deletedAt })
    expect(pages[3]).toMatchObject({ title: "Acme — ТЗ рефералки", is_favorite: 1, created_at: T.spec, updated_at: T.specUpdated })
    expect(pages[3]!.content).toBe("# Acme — Реферальная система\n\n**Статус:** финальный черновик\n\n- пункт один\n- пункт два")
    // Seeded in milliseconds: the migration's guard stores seconds.
    expect(pages[4]).toMatchObject({ title: "Идея", folder_id: "folder-ideas", created_at: T.nested, updated_at: T.nested })
    for (const page of pages) {
      expect(page).toMatchObject({ space_id: "notes-default", content_markdown: null, content_format: null, revision: 0, attachments: "[]", ai_can_edit: 1 })
    }
    // Nothing leaked into the default diary; the notes tables are untouched (no DROP).
    expect(count("diary_entries", "space_id = 'diary-default'")).toBe(0)
    expect(count("notes")).toBe(5)
    expect(count("note_folders")).toBe(2)
  })

  it("is idempotent: re-applying the migration adds nothing and overwrites nothing", () => {
    migrateDatabase(db, migrationsRoot)
    sqlite.prepare("UPDATE diary_entries SET title = 'Переименовано', revision = 3 WHERE id = 'note-spec'").run()
    sqlite.prepare("UPDATE content_spaces SET deleted_at = 1 WHERE id = 'notes-default'").run()

    applyNotesMigrationAgain()
    applyNotesMigrationAgain()

    expect(count("content_spaces", "id = 'notes-default'")).toBe(1)
    expect(count("diary_folders", "space_id = 'notes-default'")).toBe(2)
    expect(count("diary_entries", "space_id = 'notes-default'")).toBe(5)
    expect(rows("SELECT title, revision FROM diary_entries WHERE id = 'note-spec'")).toEqual([{ title: "Переименовано", revision: 3 }])
    expect(rows("SELECT deleted_at FROM content_spaces WHERE id = 'notes-default'")).toEqual([{ deleted_at: 1 }])
  })

  it("skips journal notes an older install already copied into the diary under the same id", () => {
    // db/index.ts used to backfill journal notes into diary-default with the note's id.
    sqlite.prepare(`INSERT INTO diary_entries (id, title, content, space_id, created_at, updated_at) VALUES ('note-journal', 'Untitled entry', '', 'diary-default', ${T.journal}, ${T.journal})`).run()
    migrateDatabase(db, migrationsRoot)
    expect(rows("SELECT space_id FROM diary_entries WHERE id = 'note-journal'")).toEqual([{ space_id: "diary-default" }])
    expect(count("diary_entries", "space_id = 'notes-default'")).toBe(4)
  })

  it("the diary reads the pages back: markdown notes verbatim, the HTML note converted, pages listed in the space", async () => {
    migrateDatabase(db, migrationsRoot)
    const { getDiaryEntry, listDiaryEntries } = await import("../../life/diary")
    const { listDocumentSpaces } = await import("../../life/diary-workspace")

    expect(listDocumentSpaces().map((space) => space.name)).toContain("Заметки")
    const spec = getDiaryEntry("note-spec")!
    expect(spec.contentMarkdown).toBe("# Acme — Реферальная система\n\n**Статус:** финальный черновик\n\n- пункт один\n- пункт два")
    expect(spec.legacyConflict).toBe(false)
    const html = getDiaryEntry("note-html")!
    expect(html.contentMarkdown).toContain("https://www.youtube.com/watch?v=kXwT4Of_Jvk")
    expect(html.contentMarkdown).not.toContain("<p>")
    const listed = listDiaryEntries({ spaceId: "notes-default" }).map((entry) => entry.id)
    expect(listed).toEqual(expect.arrayContaining(["note-journal", "note-html", "note-spec", "note-nested"]))
    expect(listed).not.toContain("note-deleted")
  })
})
