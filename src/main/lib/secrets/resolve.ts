/**
 * INTERNAL. The only place secret values are decrypted. Importers are
 * allow-listed in __tests__/import-guard.test.ts: no router, no engine code,
 * no UI-facing module may import this file.
 */
import { and, eq, isNull, like, not, or } from "drizzle-orm"
import { getDatabase, secrets } from "../db"
import { getRuntime } from "../../runtime"
import type { SecretScope } from "./store"

export interface ResolvedSecret {
  id: string
  name: string
  scope: SecretScope
  value: string
}

function decryptRows(rows: { id: string; name: string; scope: string; ciphertext: Buffer; backend: string }[]): ResolvedSecret[] {
  const store = getRuntime().secrets
  const out: ResolvedSecret[] = []
  for (const row of rows) {
    if (row.backend !== store.backend) continue
    try {
      out.push({ id: row.id, name: row.name, scope: row.scope as SecretScope, value: store.decryptString(row.ciphertext) })
    } catch { /* undecryptable rows are skipped, never described */ }
  }
  return out
}

/** Plugin variables are the plugin's own: never part of what a chat or a project can use. */
const PLUGIN_PREFIX = "plugin::"

/**
 * Every plugin variable of every plugin, for REDACTION only: a plugin's value must never reach a chat, a stream, a transcript
 * or a preview line, whichever chat or project it is, though it is never a secret a chat or a project can use.
 */
export function resolveAllPluginEntries(): ResolvedSecret[] {
  const cols = { id: secrets.id, name: secrets.name, scope: secrets.scope, ciphertext: secrets.ciphertext, backend: secrets.backend }
  // Shown in a redaction as the variable alone: [secret:PLUGIN_TFE_TOKEN].
  return decryptRows(getDatabase().select(cols).from(secrets).where(and(eq(secrets.scope, "global"), like(secrets.name, `${PLUGIN_PREFIX}%`))).all()).map((entry) => ({ ...entry, name: `PLUGIN_${entry.name.slice(entry.name.lastIndexOf("::") + 2)}` }))
}

/** NAME -> value of one plugin's variables, for starting its MCP server (the only reader of those rows). */
export function resolvePluginSecrets(source: string): Record<string, string> {
  const prefix = `${PLUGIN_PREFIX}${source}::`
  const cols = { id: secrets.id, name: secrets.name, scope: secrets.scope, ciphertext: secrets.ciphertext, backend: secrets.backend }
  const rows = getDatabase().select(cols).from(secrets).where(and(eq(secrets.scope, "global"), like(secrets.name, `${prefix}%`))).all()
  const out: Record<string, string> = {}
  for (const entry of decryptRows(rows)) out[entry.name.slice(prefix.length)] = entry.value
  return out
}

/** Every secret visible to a project (globals included), shadowed globals too. Order: globals first. */
export function resolveEntries(projectId: string | null): ResolvedSecret[] {
  const cols = { id: secrets.id, name: secrets.name, scope: secrets.scope, ciphertext: secrets.ciphertext, backend: secrets.backend }
  const where = projectId
    ? or(eq(secrets.scope, "global"), and(eq(secrets.scope, "project"), eq(secrets.projectId, projectId)))
    : and(eq(secrets.scope, "global"), isNull(secrets.projectId))
  const rows = getDatabase().select(cols).from(secrets).where(and(where, not(like(secrets.name, `${PLUGIN_PREFIX}%`)))).all()
  rows.sort((a, b) => (a.scope === b.scope ? 0 : a.scope === "global" ? -1 : 1))
  return decryptRows(rows)
}

/** NAME -> value, a project secret overriding a global one of the same name. */
export function resolveForProject(projectId: string | null): Record<string, string> {
  const out: Record<string, string> = {}
  for (const e of resolveEntries(projectId)) out[e.name] = e.value
  return out
}

/** Like resolveForProject but with ids, to touch the ones actually used. */
export function resolveNamed(projectId: string | null, names: string[]): { found: ResolvedSecret[]; missing: string[] } {
  const effective = new Map<string, ResolvedSecret>()
  for (const e of resolveEntries(projectId)) effective.set(e.name, e)
  const found: ResolvedSecret[] = []
  const missing: string[] = []
  for (const n of names) {
    const e = effective.get(n)
    if (e) found.push(e)
    else missing.push(n)
  }
  return { found, missing }
}

/** Every secret of every project and the globals: for output redaction that has no chat at hand (tool results). */
export function resolveAllEntries(): ResolvedSecret[] {
  const cols = { id: secrets.id, name: secrets.name, scope: secrets.scope, ciphertext: secrets.ciphertext, backend: secrets.backend }
  // A plugin variable shows in a redaction as the variable alone: [secret:PLUGIN_TFE_TOKEN].
  return decryptRows(getDatabase().select(cols).from(secrets).all()).map((entry) => (entry.name.startsWith(PLUGIN_PREFIX) ? { ...entry, name: `PLUGIN_${entry.name.slice(entry.name.lastIndexOf("::") + 2)}` } : entry))
}
