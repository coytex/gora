/**
 * Owner secrets vault: ciphertext through getRuntime().secrets, metadata in `secrets`.
 * There is deliberately NO get() here: values leave the vault only through
 * ./resolve.ts, which the agent tool, the redactor, the preview runner and the
 * `server` tool may import (see __tests__/import-guard.test.ts).
 */
import { createHmac, randomBytes } from "node:crypto"
import { and, desc, eq, isNull, like, not, or, sql } from "drizzle-orm"
import { getDatabase, projects, secretMeta, secrets, secretUsage } from "../db"
import { getRuntime } from "../../runtime"
import { isReservedName, isValidSecretName } from "../../../shared/secrets/token"

export type SecretScope = "project" | "global"
export type SecretUsageAction = "captured" | "replaced" | "write_env" | "preview_env" | "ssh_exec" | "denied"

export interface SecretMeta {
  id: string
  scope: SecretScope
  projectId: string | null
  name: string
  last4: string
  createdAt: number
  updatedAt: number
  lastUsedAt: number | null
}

export interface SecretUsageEntry {
  at: number
  secretId: string
  name: string
  action: string
  tool: string | null
  chatId: string | null
}

export type SecretErrorCode = "BAD_NAME" | "RESERVED" | "TOO_SHORT" | "TOO_LONG" | "NO_PROJECT" | "UNAVAILABLE" | "NOT_FOUND"

/** The message is the bare code: it must never echo the value. */
export class SecretError extends Error {
  constructor(readonly code: SecretErrorCode) {
    super(code)
    this.name = "SecretError"
  }
}

export const MIN_SECRET_LENGTH = 8
export const MAX_SECRET_LENGTH = 20_000
const USAGE_KEEP = 500
const PEPPER_KEY = "pepper"

let version = 1
/** Bumped on every set/delete; the redactor cache keys on it. */
export function getSecretsVersion(): number {
  return version
}
export function bumpSecretsVersion(): void {
  version++
}

// A function: modules that mock ../db without the secrets table still import this file.
const metaColumns = () => ({
  id: secrets.id,
  scope: secrets.scope,
  projectId: secrets.projectId,
  name: secrets.name,
  last4: secrets.last4,
  createdAt: secrets.createdAt,
  updatedAt: secrets.updatedAt,
  lastUsedAt: secrets.lastUsedAt,
})

function toMeta(row: { id: string; scope: string; projectId: string | null; name: string; last4: string; createdAt: number; updatedAt: number; lastUsedAt: number | null }): SecretMeta {
  return { ...row, scope: row.scope as SecretScope }
}

function pepper(): Buffer {
  const store = getRuntime().secrets
  const db = getDatabase()
  const row = db.select().from(secretMeta).where(eq(secretMeta.key, PEPPER_KEY)).get()
  if (row && row.backend === store.backend) {
    try {
      return Buffer.from(store.decryptString(row.ciphertext), "hex")
    } catch { /* regenerate below: fingerprints are only a lookup aid */ }
  }
  if (!store.isAvailable()) throw new SecretError("UNAVAILABLE")
  const fresh = randomBytes(32)
  const ciphertext = store.encryptString(fresh.toString("hex"))
  db.insert(secretMeta)
    .values({ key: PEPPER_KEY, ciphertext, backend: store.backend })
    .onConflictDoUpdate({ target: secretMeta.key, set: { ciphertext, backend: store.backend } })
    .run()
  return fresh
}

export function fingerprintOf(value: string): string {
  return createHmac("sha256", pepper()).update(value).digest("hex")
}

export function normalizeValue(value: string): string {
  return value.replace(/[\r\n]+$/, "")
}

function assertName(name: string): void {
  if (!isValidSecretName(name)) throw new SecretError("BAD_NAME")
  if (isReservedName(name)) throw new SecretError("RESERVED")
}

export interface SetSecretInput {
  name: string
  value: string
  scope: SecretScope
  projectId?: string | null
  /** Usage log context. */
  chatId?: string | null
  tool?: string | null
}

/** Upsert by (scope, project, name). Returns metadata only. */
export function setSecret(input: SetSecretInput): SecretMeta {
  assertName(input.name)
  const value = normalizeValue(input.value)
  if (value.length < MIN_SECRET_LENGTH) throw new SecretError("TOO_SHORT")
  if (value.length > MAX_SECRET_LENGTH) throw new SecretError("TOO_LONG")
  const db = getDatabase()
  let projectId: string | null = null
  if (input.scope === "project") {
    if (!input.projectId) throw new SecretError("NO_PROJECT")
    if (!db.select({ id: projects.id }).from(projects).where(eq(projects.id, input.projectId)).get()) throw new SecretError("NO_PROJECT")
    projectId = input.projectId
  }
  const store = getRuntime().secrets
  if (!store.isAvailable()) throw new SecretError("UNAVAILABLE")
  const ciphertext = store.encryptString(value)
  const fingerprint = fingerprintOf(value)
  const now = Date.now()
  const last4 = value.slice(-4)
  const where = and(
    eq(secrets.scope, input.scope),
    eq(secrets.name, input.name),
    projectId === null ? isNull(secrets.projectId) : eq(secrets.projectId, projectId),
  )
  const existing = db.select({ id: secrets.id }).from(secrets).where(where).get()
  let id: string
  if (existing) {
    id = existing.id
    db.update(secrets).set({ ciphertext, backend: store.backend, fingerprint, last4, updatedAt: now }).where(eq(secrets.id, id)).run()
  } else {
    const row = db.insert(secrets)
      .values({ scope: input.scope, projectId, name: input.name, ciphertext, backend: store.backend, fingerprint, last4, createdAt: now, updatedAt: now })
      .returning({ id: secrets.id }).get()
    id = row.id
  }
  bumpSecretsVersion()
  recordUsage(id, existing ? "replaced" : "captured", { chatId: input.chatId, tool: input.tool })
  return toMeta(db.select(metaColumns()).from(secrets).where(eq(secrets.id, id)).get()!)
}

export function deleteSecret(id: string): boolean {
  const res = getDatabase().delete(secrets).where(eq(secrets.id, id)).run()
  bumpSecretsVersion()
  return res.changes > 0
}

// ---- plugin variables --------------------------------------------------------------------------------------------------
// A plugin's settings (an API token its MCP server needs) live in this vault as global rows named `plugin::<source>::<NAME>`.
// That name cannot be written in a chat (it is not a valid secret name), so no agent can ask for the value; the rows are
// left out of the owner's list, of what a chat sees, of the safety net's lookups and of every project's secrets. Their
// values are still redacted from tool output (the redactor reads every row).

export const PLUGIN_SECRET_PREFIX = "plugin::"
const pluginRowName = (source: string, name: string) => `${PLUGIN_SECRET_PREFIX}${source}::${name}`
const notPluginRow = () => not(like(secrets.name, `${PLUGIN_SECRET_PREFIX}%`))

/** Sets one variable of a plugin. Any non-empty value is accepted (a region is short); it is never returned. */
export function setPluginSecret(source: string, name: string, value: string): void {
  const text = normalizeValue(value)
  if (!text) throw new SecretError("TOO_SHORT")
  if (text.length > MAX_SECRET_LENGTH) throw new SecretError("TOO_LONG")
  const store = getRuntime().secrets
  if (!store.isAvailable()) throw new SecretError("UNAVAILABLE")
  const db = getDatabase()
  const ciphertext = store.encryptString(text)
  const fingerprint = fingerprintOf(text)
  const now = Date.now()
  const rowName = pluginRowName(source, name)
  const where = and(eq(secrets.scope, "global"), eq(secrets.name, rowName))
  const existing = db.select({ id: secrets.id }).from(secrets).where(where).get()
  if (existing) db.update(secrets).set({ ciphertext, backend: store.backend, fingerprint, last4: "", updatedAt: now }).where(eq(secrets.id, existing.id)).run()
  else db.insert(secrets).values({ scope: "global", projectId: null, name: rowName, ciphertext, backend: store.backend, fingerprint, last4: "", createdAt: now, updatedAt: now }).run()
  bumpSecretsVersion()
}

/** Which variables of the plugin have a value (names only). */
export function pluginSecretNames(source: string): string[] {
  const prefix = pluginRowName(source, "")
  return getDatabase().select({ name: secrets.name }).from(secrets).where(and(eq(secrets.scope, "global"), like(secrets.name, `${prefix}%`))).all().map((row) => row.name.slice(prefix.length))
}

/** Removes one variable of a plugin. */
export function deletePluginSecret(source: string, name: string): boolean {
  const res = getDatabase().delete(secrets).where(and(eq(secrets.scope, "global"), eq(secrets.name, pluginRowName(source, name)))).run()
  bumpSecretsVersion()
  return res.changes > 0
}

/** Removes every variable of a plugin (it was removed). */
export function deletePluginSecrets(source: string): number {
  const res = getDatabase().delete(secrets).where(and(eq(secrets.scope, "global"), like(secrets.name, `${pluginRowName(source, "")}%`))).run()
  bumpSecretsVersion()
  return res.changes
}

/** Global secrets, plus the project's (or every project's with includeAllProjects). */
export function listSecrets(opts: { projectId?: string | null; includeAllProjects?: boolean } = {}): SecretMeta[] {
  const db = getDatabase()
  const cond = opts.includeAllProjects
    ? notPluginRow()
    : and(opts.projectId
      ? or(eq(secrets.scope, "global"), and(eq(secrets.scope, "project"), eq(secrets.projectId, opts.projectId)))
      : eq(secrets.scope, "global"), notPluginRow())
  const q = db.select(metaColumns()).from(secrets)
  return (cond ? q.where(cond) : q).orderBy(secrets.scope, secrets.name).all().map(toMeta)
}

/** Visible to a chat: its project's secrets, then globals. A project secret shadows a global one of the same name. */
export function visibleSecrets(projectId: string | null): SecretMeta[] {
  const all = listSecrets({ projectId })
  const projectNames = new Set(all.filter(s => s.scope === "project").map(s => s.name))
  return all.filter(s => s.scope === "project" || !projectNames.has(s.name))
}

/** Same value already stored (project first, then global): the safety net reuses its name. */
export function findByFingerprint(value: string, projectId: string | null): SecretMeta | null {
  const fp = fingerprintOf(normalizeValue(value))
  const db = getDatabase()
  const rows = db.select(metaColumns())
    .from(secrets)
    .where(and(
      notPluginRow(),
      eq(secrets.fingerprint, fp),
      projectId
        ? or(eq(secrets.scope, "global"), and(eq(secrets.scope, "project"), eq(secrets.projectId, projectId)))
        : eq(secrets.scope, "global"),
    ))
    .all()
  const hit = rows.find(r => r.scope === "project") ?? rows[0]
  return hit ? toMeta(hit) : null
}

export function recordUsage(secretId: string, action: SecretUsageAction, ctx: { chatId?: string | null; tool?: string | null } = {}): void {
  try {
    const db = getDatabase()
    const now = Date.now()
    db.insert(secretUsage).values({ secretId, at: now, action, chatId: ctx.chatId ?? null, tool: ctx.tool ?? null }).run()
    db.run(sql`DELETE FROM secret_usage WHERE secret_id = ${secretId} AND id NOT IN (SELECT id FROM secret_usage WHERE secret_id = ${secretId} ORDER BY at DESC, id DESC LIMIT ${USAGE_KEEP})`)
  } catch { /* the usage log is best effort */ }
}

/** Marks secrets as used (last_used_at plus a usage row). */
export function touch(ids: string[], action: SecretUsageAction, ctx: { chatId?: string | null; tool?: string | null } = {}): void {
  if (!ids.length) return
  const db = getDatabase()
  const now = Date.now()
  for (const id of ids) {
    try {
      db.update(secrets).set({ lastUsedAt: now }).where(eq(secrets.id, id)).run()
    } catch { /* gone meanwhile */ }
    recordUsage(id, action, ctx)
  }
}

export function usage(opts: { id?: string; limit?: number } = {}): SecretUsageEntry[] {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200)
  const db = getDatabase()
  const q = db.select({ at: secretUsage.at, secretId: secretUsage.secretId, name: secrets.name, action: secretUsage.action, tool: secretUsage.tool, chatId: secretUsage.chatId })
    .from(secretUsage).innerJoin(secrets, eq(secretUsage.secretId, secrets.id))
  return (opts.id ? q.where(eq(secretUsage.secretId, opts.id)) : q).orderBy(desc(secretUsage.at), desc(secretUsage.id)).limit(limit).all()
}
