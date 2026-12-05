import type Database from "better-sqlite3"
import {
  saveSubagentDefaultsSchema,
  type SaveSubagentDefaultsInput,
  type SaveSubagentDefaultsResult,
  type SubagentDefaultPolicy,
} from "../../../shared/subagent-selection"
import { getRuntime } from "../../runtime"
import { assertLocalRuntimeTarget } from "../../server-connection/registry"
import { getSqlite } from "../db"
import { getRunRegistry } from "../runs/registry"

type PreferenceRow = { provider_id: string; model_id: string | null; revision: number; updated_at: number }

/** A store is bound to one already-open profile; construction and reads never write. */
export function createSubagentPreferencesStore(sqlite: Database.Database, now: () => number = Date.now) {
  const get = (): SubagentDefaultPolicy | null => {
    const row = sqlite.prepare("SELECT provider_id, model_id, revision, updated_at FROM agent_execution_preferences WHERE id = 'subagent-default'")
      .get() as PreferenceRow | undefined
    return row ? { provider: row.provider_id, model: row.model_id, revision: row.revision, updatedAt: row.updated_at } : null
  }
  const save = (raw: SaveSubagentDefaultsInput): SaveSubagentDefaultsResult => {
    const input = saveSubagentDefaultsSchema.parse(raw)
    return sqlite.transaction((): SaveSubagentDefaultsResult => {
      const current = get()
      if ((current?.revision ?? 0) !== input.expectedRevision) return { ok: false, reason: "conflict", current }
      const revision = input.expectedRevision + 1
      const updatedAt = now()
      if (!current) {
        sqlite.prepare("INSERT INTO agent_execution_preferences (id, provider_id, model_id, revision, updated_at) VALUES ('subagent-default', ?, ?, ?, ?)")
          .run(input.provider, input.model, revision, updatedAt)
      } else {
        sqlite.prepare("UPDATE agent_execution_preferences SET provider_id = ?, model_id = ?, revision = ?, updated_at = ? WHERE id = 'subagent-default' AND revision = ?")
          .run(input.provider, input.model, revision, updatedAt, input.expectedRevision)
      }
      return { ok: true, policy: { provider: input.provider, model: input.model, revision, updatedAt } }
    }).immediate()
  }
  return { get, save }
}

/** Call before resolving SQLite so a fenced/server desktop never opens its old DB. */
export function assertSubagentPreferencesRuntime(): void {
  if (getRuntime().host.kind === "electron") assertLocalRuntimeTarget("Subagent defaults")
}

export function getSubagentDefaults(): SubagentDefaultPolicy | null {
  assertSubagentPreferencesRuntime()
  return createSubagentPreferencesStore(getSqlite()).get()
}

export function saveSubagentDefaults(input: SaveSubagentDefaultsInput): SaveSubagentDefaultsResult {
  assertSubagentPreferencesRuntime()
  if (getRunRegistry().isFenced()) throw new Error("This runtime no longer owns the profile; subagent defaults were not saved.")
  return createSubagentPreferencesStore(getSqlite()).save(input)
}
