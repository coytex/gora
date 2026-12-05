/**
 * The owner's usual payment source for spending logged through the assistant
 * («с какой карты?» is asked once; the answer is remembered here, in the
 * profile key/value store under `finance_default_source`). Named again → replaced.
 */
import type Database from "better-sqlite3"
import { getSqlite } from "../db"
import { kv } from "../db/kv"
import { getFinanceService, type PaymentSource } from "./accounts"

const KEY = "finance_default_source"
type Stored = Exclude<PaymentSource, { kind: "none" }> & { at: number }

/** The remembered source if it still exists (a deleted account or a closed card is forgotten). */
export function readDefaultSource(sqlite: Database.Database = getSqlite()): Stored | null {
  const stored = kv.getJson<Stored>(KEY, sqlite)
  if (!stored) return null
  try {
    const still = getFinanceService().resolveSource(stored.name)
    return still.kind !== "none" && still.id === stored.id ? stored : null
  } catch {
    return null
  }
}

export function rememberDefaultSource(source: PaymentSource, sqlite: Database.Database = getSqlite(), now = Date.now()): void {
  if (source.kind === "none") return
  kv.setJson(KEY, { ...source, at: now }, sqlite)
}
