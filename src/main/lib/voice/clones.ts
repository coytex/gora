/**
 * User voice clones for «Свой голос» (the expressive engine clones a short reference clip).
 * Metadata lives in the `voice_clones` table (migration 0054); the normalised reference WAV lives on
 * disk under the profile data dir and is owned by the gora-emotive sidecar (never stored in the DB blob).
 * A clone is a catalog voice `custom-<id>`; its Piper fallback uses the gender estimated at creation.
 */
import type Database from "better-sqlite3"
import { createId } from "../db/utils"

export const MAX_CLONES = 10
export const CLONE_PREFIX = "clone-"

export interface VoiceClone {
  id: string            // custom-<nanoid>
  name: string
  gender: "male" | "female"
  pitchHz: number | null
  durationSec: number | null
  consent: boolean
  createdAt: number
}

const rowToClone = (r: Record<string, unknown>): VoiceClone => ({
  id: String(r.id), name: String(r.name), gender: r.gender === "male" ? "male" : "female",
  pitchHz: r.pitch_hz == null ? null : Number(r.pitch_hz), durationSec: r.duration_sec == null ? null : Number(r.duration_sec),
  consent: Boolean(r.consent), createdAt: Number(r.created_at),
})

export function listClones(sqlite: Database.Database): VoiceClone[] {
  return (sqlite.prepare("SELECT * FROM voice_clones ORDER BY created_at DESC").all() as Record<string, unknown>[]).map(rowToClone)
}

export function getClone(sqlite: Database.Database, id: string): VoiceClone | null {
  const r = sqlite.prepare("SELECT * FROM voice_clones WHERE id = ?").get(id) as Record<string, unknown> | undefined
  return r ? rowToClone(r) : null
}

export function cloneCount(sqlite: Database.Database): number {
  return Number((sqlite.prepare("SELECT COUNT(*) c FROM voice_clones").get() as { c: number }).c)
}

/** A fresh clone id (`custom-<id>`); the bare `<id>` (without the prefix) names the reference file. */
export function newCloneId(): { id: string; bare: string } {
  const bare = createId()
  return { id: CLONE_PREFIX + bare, bare }
}
export const bareId = (id: string) => (id.startsWith(CLONE_PREFIX) ? id.slice(CLONE_PREFIX.length) : id)

export function insertClone(sqlite: Database.Database, clone: VoiceClone): void {
  sqlite.prepare("INSERT INTO voice_clones (id,name,gender,pitch_hz,duration_sec,consent,created_at) VALUES (?,?,?,?,?,?,?)")
    .run(clone.id, clone.name, clone.gender, clone.pitchHz, clone.durationSec, clone.consent ? 1 : 0, clone.createdAt)
}

export function renameClone(sqlite: Database.Database, id: string, name: string): VoiceClone | null {
  sqlite.prepare("UPDATE voice_clones SET name = ? WHERE id = ?").run(name, id)
  return getClone(sqlite, id)
}

export function deleteClone(sqlite: Database.Database, id: string): boolean {
  return sqlite.prepare("DELETE FROM voice_clones WHERE id = ?").run(id).changes > 0
}
