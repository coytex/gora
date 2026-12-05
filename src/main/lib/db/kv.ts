/**
 * The profile's key/value store: the `hub_runtime` table (migration 0019,
 * `key text PRIMARY KEY, value text`). Small runtime facts that have no table
 * of their own live here — the active Hub mode, the model settings, per-chat
 * model overrides, the day analytics and advice caches, the phone's last
 * location, the lesson state, the profile and transfer ids, attention marks.
 *
 * This module owns every statement against the table. Values are strings;
 * `getJson`/`setJson` wrap JSON for callers that store objects. Every
 * function takes the better-sqlite3 handle to use (the open profile database
 * by default), so the server and tests can pass their own.
 */
import { getSqlite } from "../db"

/** The part of a better-sqlite3 (or node:sqlite) handle the store needs. */
export interface KvSqlite {
  prepare(sql: string): {
    get(...params: unknown[]): unknown
    all(...params: unknown[]): unknown[]
    run(...params: unknown[]): unknown
  }
}

export interface KvEntry {
  key: string
  value: string | null
}

type Row = { key: string; value: string | null }

const handle = (sqlite?: KvSqlite): KvSqlite => sqlite ?? getSqlite()

/** The stored string, or null when the key is absent or holds NULL. */
export function get(key: string, sqlite?: KvSqlite): string | null {
  const row = handle(sqlite).prepare("SELECT value FROM hub_runtime WHERE key = ?").get(key) as Pick<Row, "value"> | undefined
  return row?.value ?? null
}

/** The stored JSON parsed as `T`; null when absent, empty or not valid JSON. */
export function getJson<T>(key: string, sqlite?: KvSqlite): T | null {
  const value = get(key, sqlite)
  if (!value) return null
  try {
    return JSON.parse(value) as T
  } catch {
    return null
  }
}

/** Upsert. */
export function set(key: string, value: string | null, sqlite?: KvSqlite): void {
  handle(sqlite)
    .prepare("INSERT INTO hub_runtime (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, value)
}

export function setJson(key: string, value: unknown, sqlite?: KvSqlite): void {
  set(key, JSON.stringify(value), sqlite)
}

/** Remove the key (no-op when absent). */
export function remove(key: string, sqlite?: KvSqlite): void {
  handle(sqlite).prepare("DELETE FROM hub_runtime WHERE key = ?").run(key)
}

/** `key → value` for the given keys that exist (NULL values included). */
export function getMany(keys: readonly string[], sqlite?: KvSqlite): Map<string, string | null> {
  if (keys.length === 0) return new Map()
  const rows = handle(sqlite)
    .prepare("SELECT key, value FROM hub_runtime WHERE key IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(keys)) as Row[]
  return new Map(rows.map((row) => [row.key, row.value]))
}

/**
 * Entries whose key starts with `prefix`, ordered by key (ascending unless
 * `order: "desc"`), at most `limit` of them. `%` and `_` in the prefix are
 * matched literally.
 */
export function listPrefix(
  prefix: string,
  options: { order?: "asc" | "desc"; limit?: number } = {},
  sqlite?: KvSqlite,
): KvEntry[] {
  const order = options.order === "desc" ? "DESC" : "ASC"
  const escaped = prefix.replace(/[\\%_]/g, (char) => `\\${char}`)
  const limit = options.limit ?? -1
  return handle(sqlite)
    .prepare(`SELECT key, value FROM hub_runtime WHERE key LIKE ? ESCAPE '\\' ORDER BY key ${order} LIMIT ?`)
    .all(`${escaped}%`, limit) as KvEntry[]
}

export const kv = { get, getJson, set, setJson, remove, getMany, listPrefix }
export type Kv = typeof kv
