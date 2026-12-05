/**
 * The one JSON shape of a transcribe with pronunciation, for every path
 * (`POST /voice/transcribe`, `GET /voice/pronunciation/<id>`, tRPC
 * `voice.pronunciationResult`): the scoring flat at the top level (the
 * original shape older phones read) and the same result nested under
 * `pronunciation` as an alias.
 */
import type { VoiceService } from "./service"

export type PronunciationOutput = Awaited<ReturnType<VoiceService["transcribeWithPronunciation"]>>

export function pronunciationBody(result: PronunciationOutput) {
  const p = result.pronunciation
  return {
    text: result.text, language: result.language, engine: result.engine, model: result.model, latencyMs: result.latencyMs,
    totalMs: result.totalMs, asrMs: result.asrMs, pending: result.pending,
    attempt: result.attempt,
    messageText: result.messageText,
    heardText: result.heardText,
    practiceText: result.practiceText,
    practiceLanguage: result.practiceLanguage,
    pronunciationId: result.pronunciationId,
    pronunciationError: result.pronunciationError,
    reference: p?.reference ?? null,
    referenceSource: p?.referenceSource ?? null,
    phonemes: p?.phonemes ?? null,
    heardIpa: p?.heardIpa ?? null,
    expectedIpa: p?.expectedIpa ?? null,
    alignment: p?.alignment ?? null,
    errors: p?.errors ?? null,
    overall: p?.overall ?? null,
    partial: p?.partial ?? null,
    pronunciationTiming: p?.timing ?? null,
    pronunciation: p ?? null,
  }
}

/** A long-poll answer in that shape: the scored result, or `{pronunciationId, pending: true}`. */
export function pronunciationPollBody(id: string, result: unknown) {
  const scored = result as Partial<PronunciationOutput> | null
  return scored && scored.pending === false ? pronunciationBody(scored as PronunciationOutput) : { pronunciationId: id, pending: true as const }
}
