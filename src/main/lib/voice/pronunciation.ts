/**
 * Pronunciation scoring for language practice: the self-hosted `gora-phoneme`
 * sidecar (wav2vec2 espeak-phoneme CTC + espeak-ng forced alignment, see
 * deploy/phoneme) tells which IPA phones were actually said, aligns them to the
 * intended text and scores every phone and word (GOP-style, 0–100).
 *
 * The URL is `GORA_VOICE_PHONEME_URL`; on the server deployment (where the
 * speech server is configured) it defaults to the sidecar's network name.
 */
import { extensionOf, VoiceEngineError, type FetchLike } from "./engines"
import { qualityWord } from "./pronunciation-log"
import { tm } from "../i18n"

export type PronunciationPhone = { p: string; heard: string | null; score: number; op: "ok" | "sub" | "del"; start: number | null; end: number | null }

export type PronunciationWord = {
  word: string
  /** IPA the word should have (espeak-ng, connected speech). */
  expected: string
  /** IPA actually produced over that word. */
  heard: string
  score: number
  phones: PronunciationPhone[]
  /** false: not said in a partial attempt («не сказано») — no score, not an error. */
  said?: boolean
}

export type PronunciationError = {
  word: string
  op: "sub" | "del" | "ins"
  expected: string | null
  heard: string | null
  /** th · v-w · w-v · ae · devoicing · length · soft · ih · uh · r · h · ng · sub · del · ins */
  kind: string
  /** Russian one-liner for the learner. */
  hint: string
}

export type PronunciationResult = {
  /** The text the speech was scored against. */
  reference: string
  /** "target": the phrase to repeat; "previous": the phrase before it (repeated by mistake); "heard": what ASR recognised. */
  referenceSource: "target" | "previous" | "heard"
  /** espeak-ng voice the expected phones come from (en-us, en-gb, de, fr-fr, …). */
  lang: string
  /** Phones the speaker actually produced, in order, with timings (s). */
  phonemes: Array<{ p: string; start: number; end: number }>
  heardIpa: string
  expectedIpa: string
  alignment: PronunciationWord[]
  errors: PronunciationError[]
  overall: { score: number | null; accuracy: number | null; phones: number; errors: number }
  /** A partial attempt: only words [start, end) of the reference were said; `overall` scores those. */
  partial?: { start: number; end: number; phrase: string; unsaid: string[] }
  timing: { decodeMs: number; inferMs: number; alignMs?: number; audioSec: number; totalMs: number }
}

export function phonemeServiceUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env.GORA_VOICE_PHONEME_URL?.trim()
  if (explicit) return /^https?:\/\//.test(explicit) ? explicit.replace(/\/+$/, "") : null
  return env.GORA_VOICE_LOCAL_URL ? "http://gora-phoneme:8000" : null
}

type RawScore = {
  phonemes: PronunciationResult["phonemes"]
  heard: string
  expected: string
  words: PronunciationWord[]
  errors: PronunciationError[]
  overall: PronunciationResult["overall"]
  lang: string
  timing: { decodeMs: number; inferMs: number; alignMs?: number; audioSec: number }
}

/** Only the words; numbers and symbols are not something to pronounce-check. */
export function cleanReference(text: string): string {
  return text.replace(/[^\p{L}\p{M}'’\s.,!?-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 500)
}

export async function scorePronunciation(input: {
  audio: Buffer
  mimeType: string
  reference: string
  referenceSource: PronunciationResult["referenceSource"]
  /** espeak-ng voice: en-us (default), en-gb, de, es, fr-fr, it, pt-br, pl, tr, nl. */
  lang?: string
  url?: string | null
  fetch?: FetchLike
  signal?: AbortSignal
}): Promise<PronunciationResult> {
  const url = input.url === undefined ? phonemeServiceUrl() : input.url
  if (!url) throw new VoiceEngineError("phoneme", 0, tm("srvVoice.errors.pronunciationNotConfigured"))
  const reference = cleanReference(input.reference)
  if (!reference) throw new VoiceEngineError("phoneme", 0, tm("srvVoice.errors.pronunciationNoReference"))
  const fetchImpl = input.fetch ?? fetch
  const form = new FormData()
  const type = input.mimeType.split(";")[0]!.trim() || "audio/ogg"
  form.append("file", new Blob([new Uint8Array(input.audio)], { type }), `audio.${extensionOf(type)}`)
  form.append("text", reference)
  form.append("lang", input.lang ?? "en-us")
  const started = Date.now()
  const timeout = AbortSignal.timeout(30_000)
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout
  let response: Response
  try {
    response = await fetchImpl(`${url}/score`, { method: "POST", body: form, signal })
  } catch (error) {
    if (input.signal?.aborted) throw error
    throw new VoiceEngineError("phoneme", 0, tm("srvVoice.errors.pronunciationUnavailable", { reason: error instanceof Error ? error.message : String(error) }))
  }
  if (!response.ok) {
    const body = (await response.text().catch(() => "")).slice(0, 200)
    throw new VoiceEngineError("phoneme", response.status, tm("srvVoice.errors.pronunciationFailed", { status: response.status, body }))
  }
  const raw = (await response.json()) as RawScore
  return {
    reference,
    referenceSource: input.referenceSource,
    lang: raw.lang,
    phonemes: raw.phonemes,
    heardIpa: raw.heard,
    expectedIpa: raw.expected,
    alignment: raw.words,
    errors: raw.errors,
    overall: { score: raw.overall.score, accuracy: raw.overall.accuracy, phones: raw.overall.phones, errors: raw.overall.errors },
    timing: { ...raw.timing, totalMs: Date.now() - started },
  }
}

/**
 * A partial attempt as the whole phrase: the chunk's scored words in place,
 * the other words `said: false` with no score and no errors. `overall` is the
 * chunk's.
 */
export function mergePartial(full: string, chunk: PronunciationResult, part: { start: number; end: number; phrase: string }, fullResult: PronunciationResult | null): PronunciationResult {
  const words = full.split(/\s+/).filter((w) => /\p{L}/u.test(w))
  const expected = fullResult && fullResult.alignment.length === words.length ? fullResult.alignment.map((w) => w.expected) : null
  const alignment: PronunciationWord[] = words.map((word, i) => {
    if (i >= part.start && i < part.end) return { ...(chunk.alignment[i - part.start] ?? { word, expected: expected?.[i] ?? "", heard: "", score: 0, phones: [] }), word, said: true }
    return { word, expected: expected?.[i] ?? "", heard: "", score: 0, phones: [], said: false }
  })
  return {
    ...chunk, reference: cleanReference(full), alignment, expectedIpa: fullResult?.expectedIpa ?? chunk.expectedIpa,
    partial: { ...part, unsaid: words.filter((_, i) => i < part.start || i >= part.end) },
  }
}

/** Below this a native rendition's phone counts as a recognizer blind spot. */
const NATIVE_WEAK = 60

/**
 * Calibrate an attempt with the same phrase said by a native voice: where the
 * recognizer fails the native rendition too (German ç heard as ʃ, a final ɑː
 * as a), the learner is not marked down for the same result — that is the
 * recognizer's blind spot, not an accent. Both results come from the same
 * text and espeak voice, so their expected phones line up one to one.
 */
export function calibrateWithNative(result: PronunciationResult, native: PronunciationResult | null): PronunciationResult {
  if (!native || native.reference !== result.reference || native.lang !== result.lang) return result
  const nativePhones = native.alignment.flatMap((w) => w.phones)
  const phones = result.alignment.flatMap((w) => w.phones)
  if (nativePhones.length !== phones.length || !phones.length) return result
  const forgiven = new Set<number>()
  let i = 0
  const alignment = result.alignment.map((word) => {
    const out = word.phones.map((phone) => {
      const n = nativePhones[i]!
      const index = i++
      if (phone.p !== n.p) return phone
      const nativeWeak = n.op !== "ok" || n.score < NATIVE_WEAK
      const same = (phone.heard ?? "") === (n.heard ?? "")
      if (!nativeWeak || !(same || phone.score >= n.score * 0.8)) return phone
      forgiven.add(index)
      return { ...phone, op: "ok" as const, score: Math.max(phone.score, 85) }
    })
    const score = out.length ? Math.round(out.reduce((a, p) => a + p.score, 0) / out.length) : word.score
    return { ...word, phones: out, score }
  })
  if (!forgiven.size) return result
  // Errors are listed in phone order per word: drop those on forgiven phones.
  let at = 0
  const forgivenKeys = new Set<string>()
  for (const word of result.alignment) for (const phone of word.phones) { if (forgiven.has(at)) forgivenKeys.add(`${word.word}|${phone.p}|${phone.heard ?? ""}`); at += 1 }
  const errors = result.errors.filter((e) => e.op === "ins" || !forgivenKeys.has(`${e.word}|${e.expected ?? ""}|${e.heard ?? ""}`))
  const n = phones.length
  const score = Math.round(alignment.reduce((a, w) => a + w.score * w.phones.length, 0) / Math.max(1, n))
  return {
    ...result, alignment, errors,
    overall: { ...result.overall, score, accuracy: Math.round(Math.max(0, 1 - errors.length / n) * 1000) / 1000, errors: errors.length },
  }
}

/**
 * A compact, model-readable digest of a scored attempt — what the hub
 * assistant gets as context in a pronunciation turn. Quality is in words:
 * the numbers are the phone card's, never the voice's.
 */
export function pronunciationDigest(result: PronunciationResult): string {
  const words = result.alignment
    // i18n-ignore: digest for the AI model
    .map((w) => w.said === false ? `${w.word} — не сказано` : `${w.word} — ${qualityWord(w.score)}${w.score < 85 ? ` (/${w.expected}/ → /${w.heard || "—"}/)` : ""}`)
    .join("; ")
  const errors = result.errors.slice(0, 12).map((e) => `- ${e.word}: ${e.op} ${e.expected ?? "∅"}→${e.heard ?? "∅"} [${e.kind}] ${e.hint}`)
  return [
    // i18n-ignore: digest for the AI model
    `Эталон (${result.referenceSource === "heard" ? "что распознано" : "фраза для повтора"}): «${result.reference}»`,
    result.partial
      // i18n-ignore: digest for the AI model
      ? `Сказана только часть фразы: «${result.partial.phrase}» — ${qualityWord(result.overall.score)}; не сказано: ${result.partial.unsaid.join(" ")}. Похвали/поправь сказанное и попроси договорить фразу целиком.`
      // i18n-ignore: digest for the AI model
      : `В целом: ${qualityWord(result.overall.score)}`,
    // i18n-ignore: digest for the AI model
    `Ожидалось: /${result.expectedIpa}/`,
    // i18n-ignore: digest for the AI model
    `Произнесено: /${result.heardIpa}/`,
    // i18n-ignore: digest for the AI model
    `По словам: ${words}`,
    // i18n-ignore: digest for the AI model
    errors.length ? `Ошибки:\n${errors.join("\n")}` : "Ошибок не найдено.",
  ].join("\n")
}
