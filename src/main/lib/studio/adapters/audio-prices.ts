/**
 * Студия: what cloud audio costs, as data. OpenAI's figures are from its price list (read 2026-11-28); the ones OpenAI states
 * only in tokens are Gora's estimate and say so. OpenRouter's come from its own model listing, read defensively: a price in
 * a unit we do not understand is "unknown" (null), never a wrong number.
 */
import type { StudioPrice } from "../../../../shared/studio"
import { asNumber, isRecord } from "../http"

/** Per 1M characters / per minute, converted to the unit the model shows. gpt-4o-mini-tts is billed in audio tokens: ~$0.015 per minute of speech is OpenAI's own estimate, about $0.015 per 1k characters of text. */
export const OPENAI_AUDIO_PRICES: Record<string, StudioPrice> = {
  "tts-1": { unit: "kchars", usd: 0.015, estimated: true },
  "tts-1-hd": { unit: "kchars", usd: 0.03, estimated: true },
  "gpt-4o-mini-tts": { unit: "kchars", usd: 0.015, estimated: true },
  "whisper-1": { unit: "minute", usd: 0.006 },
  "gpt-4o-transcribe": { unit: "minute", usd: 0.006, estimated: true },
  "gpt-4o-mini-transcribe": { unit: "minute", usd: 0.003, estimated: true },
}

/** `gpt-4o-mini-tts-2025-12-15` and `tts-1-1106` price like their family. */
export function openAiAudioPrice(id: string): StudioPrice | null {
  const family = id.replace(/-(\d{4}-\d{2}-\d{2}|\d{4})$/, "")
  const price = OPENAI_AUDIO_PRICES[id] ?? OPENAI_AUDIO_PRICES[family]
  return price ? { ...price } : null
}

/** A per-second price above this is an outlier in OpenRouter's listing (two entries show 0.1 and 0.36): shown as unknown. */
export const OPENROUTER_SECOND_PRICE_SUSPECT = 0.01
/** A per-character price above this is $1 per thousand characters: not believable for speech. */
export const OPENROUTER_CHAR_PRICE_SUSPECT = 0.001

const positive = (value: unknown): number | null => {
  const n = asNumber(value)
  return n !== null && n > 0 ? n : null
}

/** Speech: `pricing.prompt` is USD per input character. A completion price means a mixed token unit: unknown. */
export function openRouterSpeechPrice(pricing: unknown): StudioPrice | null {
  if (!isRecord(pricing)) return null
  if (positive(pricing.completion) !== null) return null
  const perChar = positive(pricing.prompt)
  if (perChar === null || perChar > OPENROUTER_CHAR_PRICE_SUSPECT) return null
  return { unit: "kchars", usd: Math.round(perChar * 1000 * 1e8) / 1e8 }
}

/** Transcription: `pricing.prompt` is USD per second of audio. A completion price means tokens (not seconds): unknown. */
export function openRouterTranscribePrice(pricing: unknown): StudioPrice | null {
  if (!isRecord(pricing)) return null
  if (positive(pricing.completion) !== null) return null
  const perSecond = positive(pricing.prompt)
  if (perSecond === null || perSecond > OPENROUTER_SECOND_PRICE_SUSPECT) return null
  return { unit: "minute", usd: Math.round(perSecond * 60 * 1e8) / 1e8 }
}
