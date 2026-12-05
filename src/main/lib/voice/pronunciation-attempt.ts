/**
 * Is an utterance in language practice an attempt at the phrase to repeat, or
 * conversation (Russian speech, a question, something unrelated)? Only
 * attempts are scored. When the speaker repeats the previous phrase after a
 * new one was given, the attempt is matched to that one instead.
 *
 * Whisper's free text is unreliable for accented English («Then this, then
 * that» → «10s is 10 dead»), so the phones decide: the phoneme recognizer
 * hears what was said whatever the language, and its distance to the
 * expected phones of each candidate phrase says which one was attempted.
 * The text only helps to spot Russian and questions.
 */
import type { PronunciationResult } from "./pronunciation"

export type AttemptKind = "attempt" | "conversation"
export type ConversationReason = "russian" | "question" | "unrelated" | "empty"

export type AttemptDecision = {
  kind: AttemptKind
  reason?: ConversationReason
  /** Which phrase the attempt is scored against. */
  against: "target" | "previous" | "heard" | null
  /** Phone similarity (0–1) to the chosen phrase; null without phones. */
  similarity: number | null
  /** Only a contiguous part of the phrase was said (words [start, end) of it): score those, the rest is «не сказано». */
  partial?: { start: number; end: number; phrase: string }
}

/** Length marks, stress and palatalisation never decide which phrase was meant. */
function base(phone: string): string {
  return phone.replace(/[ːˑˈˌʲ̃]/g, "")
}

/** Sounds a learner confuses with each other land in one class for matching. */
const CLASS: Record<string, string> = {
  ə: "ə", ɐ: "ə", ʌ: "ə", ɜ: "ə", ɚ: "ə", ɝ: "ə", ᵻ: "ə",
  i: "i", ɪ: "i", e: "e", ɛ: "e", æ: "e", a: "a", ɑ: "a", ɒ: "a", ɔ: "a", o: "o", u: "u", ʊ: "u",
  ɡ: "g", g: "g", ɹ: "r", r: "r", ɾ: "r",
}
const NEAR = [
  ["θ", "ð", "s", "z", "t", "d", "f", "v"],
  ["w", "v", "u"],
  ["ʃ", "ʒ", "s", "z", "tʃ", "dʒ"],
  ["p", "b"], ["k", "g"], ["m", "n", "ŋ"], ["h", "x"], ["l", "r"],
]

function norm(phone: string): string {
  const b = base(phone)
  return CLASS[b] ?? b
}

function substitution(a: string, b: string): number {
  if (a === b) return 0
  if (NEAR.some((group) => group.includes(a) && group.includes(b))) return 0.5
  return 1
}

/** 1 − weighted edit distance / longer length, over space-separated IPA phones. */
export function phoneSimilarity(heardIpa: string, expectedIpa: string): number | null {
  const a = heardIpa.split(/\s+/).filter(Boolean).map(norm)
  const b = expectedIpa.split(/\s+/).filter(Boolean).map(norm)
  if (!a.length || !b.length) return a.length || b.length ? 0 : null
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i]
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + substitution(a[i - 1]!, b[j - 1]!))
    }
    prev = row
  }
  return Math.max(0, 1 - prev[b.length]! / Math.max(a.length, b.length))
}

const latinWords = (text: string) => (text.toLowerCase().normalize("NFC").match(/[\p{Script=Latin}']+/gu) ?? []).map((w) => w.replace(/'/g, ""))
const allWords = (text: string) => text.match(/[\p{L}']+/gu) ?? []

/** Character-level similarity of the Latin-script words (0–1); accents count as letters. */
export function textSimilarity(heard: string, phrase: string): number {
  const a = latinWords(heard).join(" ")
  const b = latinWords(phrase).join(" ")
  if (!a || !b) return 0
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i]
    for (let j = 1; j <= b.length; j += 1) row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = row
  }
  return Math.max(0, 1 - prev[b.length]! / Math.max(a.length, b.length))
}

/** Whisper's stock lines on silence or unclear audio (subtitle credits and the like). */
// i18n-ignore: regex over recognized Russian speech
const HALLUCINATION = /(transcribed|translated|subtitles?|captions?)\s+by\b|thank(s| you) for watching|amara\.org|продолжение следует|субтитр|редактор субтитров|спасибо за просмотр|untertitel|sous-titr/i

/**
 * ASR text as a person said it: no stock hallucinations, a looped token
 * («H. H. H. …», «сисисис…») cut to one, no quotes wrapped around the whole.
 * Empty when nothing real is left.
 */
export function cleanHeard(text: string | null | undefined): string {
  let t = (text ?? "").trim()
  if (!t) return ""
  if (HALLUCINATION.test(t)) return ""
  // A run of 1–6 letters repeated 4+ times in a row («зинксисисис…») → once.
  t = t.replace(/(\p{L}{1,6}?)\1{3,}/gu, "$1")
  // The same word/phrase said 3+ times in a row («H. H. H.», «I think so — I think so»): once.
  t = t.replace(/((?:[\p{L}']+[\s.,!?—–-]*){1,4}?)(?:\s*[—–-]?\s*\1){2,}/giu, "$1")
  t = t.replace(/^[«"“„]+\s*/, "").replace(/\s*[»"”]+([.!?…]*)$/, "$1").trim()
  return t.length > 160 && !/\s/.test(t.slice(0, 80)) ? "" : t
}

/** Most of the letters are Cyrillic, or whisper detected Russian. */
export function isRussianSpeech(text: string, language?: string | null): boolean {
  const cyr = (text.match(/\p{Script=Cyrillic}/gu) ?? []).length
  const lat = (text.match(/[A-Za-z]/g) ?? []).length
  if (cyr + lat === 0) return /^(ru|russian)$/i.test(language ?? "")
  return cyr > lat || (/^(ru|russian)$/i.test(language ?? "") && cyr > 0)
}

const QUESTION_START = /^(well,?\s+)?(how|what|why|when|where|which|who|can|could|should|would|is|are|do|does|did|so|ok|okay)\b/i

export function isQuestion(text: string): boolean {
  const t = text.trim().replace(/^[«"“„']+|[»"”'.]+$/g, "").trim()
  return /[?？]\s*$/.test(t) || (QUESTION_START.test(t) && latinWords(t).length >= 4)
}

/** Clearly the phrase, whatever ASR wrote. */
const STRONG_PHONES = 0.72
const STRONG_TEXT = 0.8
/** A Russian-script utterance this close in phones is a try at the phrase («Бед» for bad). */
const RU_ATTEMPT_PHONES = 0.4
/** A Latin-script utterance: phones and the target-language text must both agree. */
const ATTEMPT_PHONES = 0.55
const ATTEMPT_TEXT = 0.3
const TEXT_ALONE = 0.6
/** The previous phrase wins only when clearly closer. */
const PREVIOUS_MARGIN = 0.12

/** Russian replies that are talk, not a try: «да», «ещё раз», «не понял», «сложно». */
// i18n-ignore: regex over recognized Russian speech
const RU_TALK = /^(да|нет|ага|угу|стоп|хватит|ещё|еще|давай|не|ни|что|как|почему|зачем|можно|повтори|понял|поняла|понятно|окей|ок|хорошо|ладно|дальше|спасибо|привет|пока|сложно|трудно|устал|устала|помоги|подскажи|покажи|объясни|нормально|отлично|круто|класс|супер|слушай|подожди|погоди|извини|блин|а|и|ну|так|это|я|мне|ты)(?!\p{L})/iu

/** Short Latin-script replies that are talk, not a try. */
const LATIN_TALK = /^(ok|okay|yes|yeah|no|nope|next|again|stop|wait|thanks|thank you|hello|hi|ja|nein|danke|weiter|oui|non|merci|si|sí|gracias|grazie|sim|não|tak|nie|evet|hayır|nee)$/i

/** A partial try must match its chunk this well (text, or phones with some text). */
const PARTIAL_TEXT = 0.7
const PARTIAL_PHONES = 0.6

/**
 * The contiguous chunk of the phrase the utterance matches best («Guten Tag»
 * of «Guten Tag, ich heiße Anna»), word-level and phoneme-aware: the chunk's
 * expected phones come from the full-phrase scoring. Null when no chunk
 * shorter than the phrase matches well enough.
 */
export function partialChunk(phrase: string, result: PronunciationResult | null, said: string[]): AttemptDecision["partial"] | null {
  const words = phrase.split(/\s+/).filter((w) => /\p{L}/u.test(w))
  if (words.length < 2) return null
  const aligned = result && result.alignment.length === words.length ? result.alignment : null
  const spoken = Math.max(...said.map((t) => allWords(t).length), 0)
  if (!spoken || spoken >= words.length + 1) return null
  let best: { start: number; end: number; score: number } | null = null
  for (let size = Math.max(1, spoken - 1); size <= Math.min(words.length - 1, spoken + 1); size += 1) {
    for (let start = 0; start + size <= words.length; start += 1) {
      const chunk = words.slice(start, start + size).join(" ")
      const text = Math.max(...said.map((t) => textSimilarity(t, chunk)))
      const phones = aligned && result ? phoneSimilarity(result.heardIpa, aligned.slice(start, start + size).map((w) => w.expected).join(" ")) : null
      const ok = text >= PARTIAL_TEXT || ((phones ?? 0) >= PARTIAL_PHONES && text >= 0.4)
      const score = Math.max(text, phones ?? 0)
      if (ok && (!best || score > best.score)) best = { start, end: start + size, score }
    }
  }
  return best ? { start: best.start, end: best.end, phrase: words.slice(best.start, best.end).join(" ").replace(/[.,!?;:…]+$/, "") } : null
}

/**
 * Decide from the transcripts and the phone scores against the current and
 * (optionally) the previous phrase. `transcript` is the free (mixed/auto)
 * pass; `practiceText` the pass forced to the lesson language — short words
 * come back in Cyrillic from the first («bad» → «Бед»), so the text test uses
 * the second.
 */
export function classifyAttempt(input: {
  transcript: string
  language?: string | null
  practiceText?: string | null
  target?: { phrase: string; result: PronunciationResult | null } | null
  previous?: { phrase: string; result: PronunciationResult | null } | null
}): AttemptDecision {
  const transcript = input.transcript.trim()
  const practice = input.practiceText?.trim() || null
  const sim = (c: { phrase: string; result: PronunciationResult | null } | null | undefined) => {
    if (!c) return null
    const phones = c.result ? phoneSimilarity(c.result.heardIpa, c.result.expectedIpa) : null
    const text = Math.max(textSimilarity(practice ?? transcript, c.phrase), practice ? textSimilarity(transcript, c.phrase) : 0)
    return { phones, text, best: Math.max(phones ?? 0, text), words: allWords(c.phrase).length }
  }
  const current = sim(input.target)
  const previous = sim(input.previous)
  const heardNothing = !transcript && !practice && !(input.target?.result?.heardIpa || "").trim()
  if (heardNothing) return { kind: "conversation", reason: "empty", against: null, similarity: null }

  // No phrase to repeat: free speech is scored against itself, unless it is Russian.
  if (!current) {
    if (isRussianSpeech(transcript, input.language)) return { kind: "conversation", reason: "russian", against: null, similarity: null }
    return latinWords(practice ?? transcript).length ? { kind: "attempt", against: "heard", similarity: null } : { kind: "conversation", reason: "empty", against: null, similarity: null }
  }

  // The previous phrase, said again after a new one was given.
  const usePrevious = Boolean(previous && previous.best >= ATTEMPT_PHONES && previous.best > current.best + PREVIOUS_MARGIN)
  const chosen = usePrevious ? previous! : current
  const against = usePrevious ? "previous" as const : "target" as const
  const phones = chosen.phones ?? 0
  const attempt = { kind: "attempt" as const, against, similarity: chosen.phones }
  if (phones >= STRONG_PHONES || chosen.text >= STRONG_TEXT) return attempt
  if (isQuestion(transcript)) return { kind: "conversation", reason: "question", against: null, similarity: chosen.phones }
  const chosenInput = usePrevious ? input.previous! : input.target!
  const part = partialChunk(chosenInput.phrase, chosenInput.result, [practice, transcript].filter((t): t is string => Boolean(t)))

  if (isRussianSpeech(transcript, input.language)) {
    const words = allWords(transcript).length
    const talk = words >= 4 || RU_TALK.test(transcript.replace(/^[^\p{L}]+/u, ""))
    if (talk) return { kind: "conversation", reason: "russian", against: null, similarity: chosen.phones }
    // One or two Russian-script words for a one- or two-word phrase: a (bad) try at it.
    const shortTry = chosen.words <= 2 && words <= 2
    if (phones >= RU_ATTEMPT_PHONES || chosen.text >= 0.5 || shortTry) return attempt
    if (part) return { ...attempt, partial: part }
    return { kind: "conversation", reason: "russian", against: null, similarity: chosen.phones }
  }

  const agree = chosen.phones == null ? chosen.text >= TEXT_ALONE : (phones >= ATTEMPT_PHONES && chosen.text >= ATTEMPT_TEXT) || chosen.text >= TEXT_ALONE
  if (agree) return attempt
  if (part) return { ...attempt, partial: part }
  // One or two words for a one- or two-word phrase, not a talk word («ok», «next»): a (bad) try at it («a son» for «schön»).
  const said = allWords(practice ?? transcript)
  if (chosen.words <= 2 && said.length && said.length <= 2 && !LATIN_TALK.test(said.join(" "))) return attempt
  return { kind: "conversation", reason: "unrelated", against: null, similarity: chosen.phones }
}
