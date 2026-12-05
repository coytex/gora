/**
 * Starred («Помеченные») and recently opened («Недавние») items of the file
 * manager, in the profile database (`file_stars`, `file_recents`, migration
 * 0056). Paths are drive paths `<rootId>/<relative>`; when an item moves the
 * marks follow it (`relocate`), when it is trashed they go.
 */
import type Database from "better-sqlite3"

const MAX_RECENTS = 200
const clean = (path: string) => path.replace(/^\/+|\/+$/g, "")

export function createFileMarks(db: () => Database.Database) {
  return {
    star(paths: string[], now = Date.now()): void {
      const sqlite = db()
      const insert = sqlite.prepare("INSERT INTO file_stars (path, created_at) VALUES (?, ?) ON CONFLICT(path) DO NOTHING")
      sqlite.transaction(() => { for (const path of paths) insert.run(clean(path), now) })()
    },
    unstar(paths: string[]): void {
      const sqlite = db()
      const remove = sqlite.prepare("DELETE FROM file_stars WHERE path = ?")
      sqlite.transaction(() => { for (const path of paths) remove.run(clean(path)) })()
    },
    starred(): Array<{ path: string; createdAt: number }> {
      return (db().prepare("SELECT path, created_at FROM file_stars ORDER BY created_at DESC").all() as Array<{ path: string; created_at: number }>)
        .map((row) => ({ path: row.path, createdAt: row.created_at }))
    },
    starredSet(): Set<string> {
      return new Set((db().prepare("SELECT path FROM file_stars").all() as Array<{ path: string }>).map((row) => row.path))
    },
    /** Opened or previewed: moves to the top of «Недавние» (at most 200 kept). */
    recordRecent(path: string, now = Date.now()): void {
      const sqlite = db()
      sqlite.transaction(() => {
        sqlite.prepare("INSERT INTO file_recents (path, opened_at) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET opened_at = excluded.opened_at").run(clean(path), now)
        sqlite.prepare("DELETE FROM file_recents WHERE path NOT IN (SELECT path FROM file_recents ORDER BY opened_at DESC LIMIT ?)").run(MAX_RECENTS)
      })()
    },
    recent(limit = 50): Array<{ path: string; openedAt: number }> {
      return (db().prepare("SELECT path, opened_at FROM file_recents ORDER BY opened_at DESC LIMIT ?").all(Math.min(Math.max(1, limit), MAX_RECENTS)) as Array<{ path: string; opened_at: number }>)
        .map((row) => ({ path: row.path, openedAt: row.opened_at }))
    },
    forgetRecent(paths: string[]): void {
      const sqlite = db()
      const remove = sqlite.prepare("DELETE FROM file_recents WHERE path = ?")
      sqlite.transaction(() => { for (const path of paths) remove.run(clean(path)) })()
    },
    /** `from` (and everything under it) is now at `to`; `to` = null: it left the drive (trash). */
    relocate(fromRaw: string, toRaw: string | null): void {
      const from = clean(fromRaw), to = toRaw === null ? null : clean(toRaw)
      if (!from) return
      const sqlite = db()
      // SQLite's substr counts code points, like [...string].
      const n = [...from].length
      sqlite.transaction(() => {
        for (const table of ["file_stars", "file_recents"] as const) {
          if (to === null) {
            sqlite.prepare(`DELETE FROM ${table} WHERE path = ? OR substr(path, 1, ?) = ?`).run(from, n + 1, `${from}/`)
          } else {
            sqlite.prepare(`UPDATE OR REPLACE ${table} SET path = ? || substr(path, ?) WHERE path = ? OR substr(path, 1, ?) = ?`)
              .run(to, n + 1, from, n + 1, `${from}/`)
          }
        }
      })()
    },
  }
}

export type FileMarks = ReturnType<typeof createFileMarks>
