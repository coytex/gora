/**
 * English practice memory: recent scored attempts (for the hub turn that
 * follows a transcription — the phone sends back their id) and the owner's
 * pronunciation progress log (recurring errors with counts, recent scores),
 * kept in `hub_runtime` so it survives restarts and every client sees it.
 */
import { randomUUID } from "node:crypto"
import type Database from "better-sqlite3"
import { kv } from "../db/kv"
import type { AttemptDecision } from "./pronunciation-attempt"
import type { PronunciationResult } from "./pronunciation"

// ── recent attempts (in memory, 30 min) ──────────────────────────────────

const ATTEMPT_TTL_MS = 30 * 60_000
export type RememberedAttempt = {
  transcript: string
  /** null: conversation, nothing was scored. */
  result: PronunciationResult | null
  decision?: AttemptDecision
  /** The phrase given to repeat (when there was one). */
  target?: string | null
  /** Still being scored (async transcribe): only the free ASR text is known. */
  pending?: boolean
  /** Async: the free pass's text the turn was sent with (when the language pass heard it differently). */
  heardFirst?: string
}
const attempts = new Map<string, RememberedAttempt & { at: number }>()
const waiting = new Map<string, Array<() => void>>()

const newAttemptId = () => `pr_${randomUUID().replace(/-/g, "").slice(0, 16)}`

export function rememberAttempt(attempt: RememberedAttempt, now = Date.now(), id = newAttemptId()): string {
  for (const [old, a] of attempts) if (now - a.at > ATTEMPT_TTL_MS) attempts.delete(old)
  while (attempts.size >= 200) attempts.delete(attempts.keys().next().value!)
  attempts.set(id, { ...attempt, at: now })
  if (!attempt.pending) {
    for (const wake of waiting.get(id) ?? []) wake()
    waiting.delete(id)
  }
  return id
}

/** An id for an attempt still being scored; `rememberAttempt(…, id)` settles it. */
export function reserveAttempt(transcript: string, target?: string | null): string {
  return rememberAttempt({ transcript, result: null, target, pending: true })
}

export function recallAttempt(id: string, now = Date.now()): RememberedAttempt | null {
  const a = attempts.get(id)
  if (!a || now - a.at > ATTEMPT_TTL_MS) return null
  const { at: _at, ...attempt } = a
  return attempt
}

/** The attempt once it is scored, waiting up to `ms` (the pending one after that). */
export async function waitForAttempt(id: string | null | undefined, ms: number): Promise<RememberedAttempt | null> {
  if (!id) return null
  const now = recallAttempt(id)
  if (!now?.pending) return now
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms)
    function done() { clearTimeout(timer); resolve() }
    waiting.set(id, [...(waiting.get(id) ?? []), done])
  })
  return recallAttempt(id)
}

// A turn answered before its attempt was scored: the next turn in that chat gets the late analysis.
const lateBySubChat = new Map<string, string>()
export function deferAttempt(subChatId: string, id: string): void {
  lateBySubChat.set(subChatId, id)
}
export function takeLateAttempt(subChatId: string, currentId?: string | null): RememberedAttempt | null {
  const id = lateBySubChat.get(subChatId)
  if (!id) return null
  if (id === currentId) { if (!recallAttempt(id)?.pending) lateBySubChat.delete(subChatId); return null }
  const attempt = recallAttempt(id)
  if (attempt?.pending) return null
  lateBySubChat.delete(subChatId)
  return attempt
}

// ── progress log (hub_runtime) ───────────────────────────────────────────

const KEY = "pronunciation_log"

export type PronunciationLog = {
  attempts: number
  updatedAt: number
  /** "θ→s" → how often, in which words, which kind. */
  errors: Record<string, { kind: string; count: number; words: string[]; lastAt: number }>
  /** Newest last; at most 50. */
  recent: Array<{ at: number; reference: string; score: number | null }>
  /** End-of-lesson summaries, newest last; at most 30. */
  lessons: Array<{ at: number; improved: string; drill: string }>
}

const empty = (): PronunciationLog => ({ attempts: 0, updatedAt: 0, errors: {}, recent: [], lessons: [] })

export function readPronunciationLog(sqlite: Database.Database): PronunciationLog {
  try {
    const stored = kv.getJson<PronunciationLog>(KEY, sqlite)
    return stored ? { ...empty(), ...stored } : empty()
  } catch {
    return empty()
  }
}

export function recordAttempt(sqlite: Database.Database, result: PronunciationResult, now = Date.now()): PronunciationLog {
  const log = readPronunciationLog(sqlite)
  log.attempts += 1
  log.updatedAt = now
  for (const e of result.errors) {
    const key = `${e.expected ?? "∅"}→${e.heard ?? "∅"}`
    const entry = log.errors[key] ?? { kind: e.kind, count: 0, words: [], lastAt: now }
    entry.count += 1
    entry.lastAt = now
    const word = e.word.replace(/[^\p{L}'’-]/gu, "").toLowerCase()
    if (word && !entry.words.includes(word)) entry.words = [...entry.words, word].slice(-8)
    log.errors[key] = entry
  }
  // Keep the 60 most frequent patterns.
  const kept = Object.entries(log.errors).sort((a, b) => b[1].count - a[1].count).slice(0, 60)
  log.errors = Object.fromEntries(kept)
  log.recent = [...log.recent, { at: now, reference: result.reference.slice(0, 120), score: result.overall.score }].slice(-50)
  write(sqlite, log)
  return log
}

function write(sqlite: Database.Database, log: PronunciationLog) {
  kv.setJson(KEY, log, sqlite)
}

export function recordLessonSummary(sqlite: Database.Database, summary: { at: number; improved: string; drill: string }): PronunciationLog {
  const log = readPronunciationLog(sqlite)
  log.lessons = [...log.lessons, { at: summary.at, improved: summary.improved, drill: summary.drill }].slice(-30)
  log.updatedAt = summary.at
  write(sqlite, log)
  return log
}

/** «Повторяющиеся ошибки: θ→s ×12 (think, thing), v→w ×5 (very) · последние попытки в основном средне · прошлый урок: …». */
export function progressDigest(log: PronunciationLog): string | null {
  if (!log.attempts && !log.lessons.length) return null
  const top = Object.entries(log.errors).sort((a, b) => b[1].count - a[1].count).filter(([, e]) => e.count >= 2).slice(0, 6)
  const last = log.recent.slice(-10).map((r) => r.score).filter((s): s is number => s != null)
  const avg = last.length ? Math.round(last.reduce((a, b) => a + b, 0) / last.length) : null
  // i18n-ignore: digest for the AI model
  const parts = [`Попыток всего: ${log.attempts}${avg != null ? `, последние ${last.length} в среднем — ${qualityWord(avg)}` : ""}.`]
  // i18n-ignore: digest for the AI model
  if (top.length) parts.push(`Повторяющиеся ошибки: ${top.map(([k, e]) => `${k} ×${e.count} [${e.kind}] (${e.words.slice(-3).join(", ")})`).join("; ")}.`)
  const lesson = log.lessons.at(-1)
  // i18n-ignore: digest for the AI model
  if (lesson) parts.push(`Прошлый урок: лучше — ${lesson.improved}; тренировать — ${lesson.drill}.`)
  return parts.join(" ")
}

/** The model gets words, not numbers: numbers belong on the phone's card. */
export function qualityWord(score: number | null | undefined): string {
  // i18n-ignore: digest for the AI model
  if (score == null) return "не оценено"
  // i18n-ignore: digest for the AI model
  if (score >= 85) return "хорошо"
  // i18n-ignore: digest for the AI model
  if (score >= 60) return "средне"
  // i18n-ignore: digest for the AI model
  return "плохо"
}
