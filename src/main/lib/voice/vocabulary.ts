/**
 * Recognition biasing: the words the owner actually says that a generic model
 * gets wrong (names, projects, boards, habits, their «Словарь»). Priority:
 * dictionary, the phone's hints (its contact names), people, projects,
 * boards, habits. Engines get it as a prompt (Whisper / gpt-4o-transcribe) or
 * a keyterm list (Deepgram).
 */
import type Database from "better-sqlite3"
import { createId } from "../db/utils"
import { tm } from "../i18n"

const MAX_TERMS = 200
const MAX_USER_TERMS = 500

/** The owner's «Словарь»: a term + the ways recognition got it wrong (aliases, fixed after transcription). */
export interface VocabularyItem {
  id: string
  term: string
  aliases: string[]
  source: "user" | "dossier" | "projects" | "boards" | "habits"
}

// The `voice_vocabulary` table is created by migration 0054.

const cleanTerm = (value: string) => value.replace(/[\r\n\t"]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80)

function rowsOf(sqlite: Database.Database): VocabularyItem[] {
  return (sqlite.prepare("SELECT id, term, aliases FROM voice_vocabulary ORDER BY created_at, rowid").all() as Array<{ id: string; term: string; aliases: string }>)
    .map((row) => ({ id: row.id, term: row.term, aliases: safeList(row.aliases), source: "user" as const }))
}

function safeList(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []
  } catch {
    return []
  }
}

export function listUserVocabulary(sqlite: Database.Database): VocabularyItem[] {
  return rowsOf(sqlite)
}

/** Add a term, or merge aliases into the existing one with the same spelling (case-insensitive). */
export function addVocabularyTerm(sqlite: Database.Database, input: { term: string; aliases?: string[] }, now = Date.now()): VocabularyItem {
  const term = cleanTerm(input.term)
  if (term.length < 2) throw new Error(tm("srvVoice.errors.termTooShort"))
  const aliases = normalizeTerms((input.aliases ?? []).map(cleanTerm).filter((a) => a.toLowerCase() !== term.toLowerCase()), 20)
  const existing = rowsOf(sqlite).find((item) => item.term.toLowerCase() === term.toLowerCase())
  if (existing) {
    const merged = normalizeTerms([...existing.aliases, ...aliases], 20)
    sqlite.prepare("UPDATE voice_vocabulary SET term = ?, aliases = ? WHERE id = ?").run(term, JSON.stringify(merged), existing.id)
    return { ...existing, term, aliases: merged }
  }
  if (rowsOf(sqlite).length >= MAX_USER_TERMS) throw new Error(tm("srvVoice.errors.vocabularyFull", { max: MAX_USER_TERMS }))
  const item: VocabularyItem = { id: createId(), term, aliases, source: "user" }
  sqlite.prepare("INSERT INTO voice_vocabulary (id, term, aliases, created_at) VALUES (?, ?, ?, ?)").run(item.id, term, JSON.stringify(aliases), now)
  return item
}

export function removeVocabularyTerm(sqlite: Database.Database, id: string): boolean {
  return sqlite.prepare("DELETE FROM voice_vocabulary WHERE id = ?").run(id).changes > 0
}

/** Settings textarea: one term per line; kept terms keep their aliases. */
export function replaceVocabularyTerms(sqlite: Database.Database, terms: string[], now = Date.now()): VocabularyItem[] {
  const wanted = normalizeTerms(terms.map(cleanTerm), MAX_USER_TERMS)
  const current = rowsOf(sqlite)
  const keep = new Set(wanted.map((t) => t.toLowerCase()))
  const tx = sqlite.transaction(() => {
    for (const item of current) if (!keep.has(item.term.toLowerCase())) removeVocabularyTerm(sqlite, item.id)
    wanted.forEach((term, i) => addVocabularyTerm(sqlite, { term }, now + i))
  })
  tx()
  return rowsOf(sqlite)
}

/** Replace the recognised aliases with their terms (whole words, case-insensitive). */
export function applyAliases(text: string, items: VocabularyItem[]): string {
  let out = text
  const pairs = items.flatMap((item) => item.aliases.map((alias) => ({ alias, term: item.term }))).sort((a, b) => b.alias.length - a.alias.length)
  for (const { alias, term } of pairs) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu"), () => term)
  }
  return out
}

function names(sqlite: Database.Database, sql: string): string[] {
  try {
    return (sqlite.prepare(sql).all() as Array<{ name: string | null }>).map((row) => row.name ?? "")
  } catch {
    return [] // A table missing on an older profile must not break voice.
  }
}

export function normalizeTerms(terms: Iterable<string>, max = MAX_TERMS): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of terms) {
    const term = raw.replace(/[\r\n\t"]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80)
    if (term.length < 2 || /^\d+$/.test(term)) continue
    const key = term.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(term)
    if (out.length >= max) break
  }
  return out
}

/** Everything the engines are biased with, by source (for `voice.vocabulary.list`). */
export function listVocabulary(sqlite: Database.Database): VocabularyItem[] {
  const auto = (source: VocabularyItem["source"], list: string[]) => list.map((term, i) => ({ id: `auto:${source}:${i}`, term, aliases: [], source }))
  return [
    ...rowsOf(sqlite),
    ...auto("dossier", names(sqlite, "SELECT name FROM people ORDER BY importance DESC, COALESCE(last_contact_at, 0) DESC LIMIT 120")),
    ...auto("projects", names(sqlite, "SELECT name FROM projects ORDER BY updated_at DESC LIMIT 40")),
    ...auto("boards", names(sqlite, "SELECT title AS name FROM boards WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 40")),
    ...auto("habits", names(sqlite, "SELECT name FROM habits WHERE is_active = 1 LIMIT 40")),
  ]
}

export function buildVocabulary(sqlite: Database.Database, input: { hints?: string[] }): string[] {
  return normalizeTerms([
    ...rowsOf(sqlite).map((item) => item.term),
    ...(input.hints ?? []).slice(0, 100),
    ...names(sqlite, "SELECT name FROM people ORDER BY importance DESC, COALESCE(last_contact_at, 0) DESC LIMIT 120"),
    ...names(sqlite, "SELECT name FROM projects ORDER BY updated_at DESC LIMIT 40"),
    ...names(sqlite, "SELECT title AS name FROM boards WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 40"),
    ...names(sqlite, "SELECT name FROM habits WHERE is_active = 1 LIMIT 40"),
  ])
}

/** A Whisper-style prompt within `maxChars` (the prompt biases spelling and punctuation). */
export function vocabularyPrompt(terms: string[], maxChars: number): string {
  // i18n-ignore: ASR prompt
  const head = "Разговор на русском с правильной пунктуацией. Имена и термины: "
  let prompt = head
  for (const term of terms) {
    const next = `${prompt === head ? "" : ", "}${term}`
    if (prompt.length + next.length + 1 > maxChars) break
    prompt += next
  }
  // i18n-ignore: ASR prompt
  return prompt === head ? "Разговор на русском с правильной пунктуацией." : `${prompt}.`
}
