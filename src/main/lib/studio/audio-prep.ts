/**
 * Студия: getting audio ready for a transcription model, and putting a transcript back together. A file the owner gave (audio, or
 * a video's sound) is normalised to 16 kHz mono and encoded to a format the model takes. When it is longer or bigger than the
 * model accepts per call, it is cut near each target boundary at a silence (no overlap, so no seam to deduplicate), and the
 * pieces' timestamps are shifted by their offsets when the transcripts are merged. ffmpeg runs through media-process/ffmpeg.ts:
 * argument arrays only, a shared concurrency cap, a timeout on every run.
 */
import { mkdir, rm, stat } from "node:fs/promises"
import { join } from "node:path"
import { STUDIO_LIMITS, type StudioModel, type StudioTranscript } from "../../../shared/studio"
import { execRunner, MEDIA_TIMEOUT_MS, PROTOCOLS, sizeLimit, withMediaSlot, type MediaRunner } from "../media-process/ffmpeg"
import { cleanProviderText, StudioFailure, withoutPaths } from "./errors"
import type { StudioInputAudio } from "./adapters/types"
import { probeAudio, type AudioInfo } from "./media"

export type PrepFormat = "wav" | "mp3" | "flac"

const FORMATS: Record<PrepFormat, { mime: string; bytesPerSec: number; codec: string[] }> = {
  // 16 kHz mono 16-bit PCM.
  wav: { mime: "audio/wav", bytesPerSec: 32_000, codec: ["-c:a", "pcm_s16le"] },
  mp3: { mime: "audio/mpeg", bytesPerSec: 6_000, codec: ["-c:a", "libmp3lame", "-b:a", "48k"] },
  flac: { mime: "audio/flac", bytesPerSec: 20_000, codec: ["-c:a", "flac"] },
}

/** A chunk never fills the model's byte limit to the brim: encoders vary and a container adds a header. */
const BYTES_HEADROOM = 0.9
/** The shortest chunk worth planning for, seconds (a model limit below this is taken as this). */
const MIN_CHUNK_SEC = 10
/** The search window for a cut: the last 40% of a chunk's target length. */
const CUT_WINDOW = 0.4
export const SILENCE_FILTER = "silencedetect=noise=-35dB:d=0.4"

const BASE = ["-hide_banner", "-nostdin", "-loglevel", "error"]
const GUARD = ["-y"]

export interface Silence { start: number; end: number }
export interface Span { start: number; end: number }

/** The format a model gets: wav when it fits in one call, else the smallest that does (mp3), as long as the model says nothing else. */
export function chooseInputFormat(model: Pick<StudioModel, "maxInputBytes">, durationSec: number | null, preferred: PrepFormat = "wav"): PrepFormat {
  if (!model.maxInputBytes || durationSec === null) return preferred
  const fits = (format: PrepFormat) => durationSec * FORMATS[format].bytesPerSec <= model.maxInputBytes! * BYTES_HEADROOM
  if (fits(preferred)) return preferred
  // Even mp3 may not fit in one call: it is the smallest format, and the file is then split.
  return "mp3"
}

/** How long one chunk may be, seconds, or null when the whole file goes in one call. */
export function chunkTargetSeconds(model: Pick<StudioModel, "maxInputBytes" | "maxInputSeconds">, format: PrepFormat, durationSec: number): number | null {
  const bySeconds = model.maxInputSeconds ? model.maxInputSeconds : Infinity
  const byBytes = model.maxInputBytes ? Math.floor((model.maxInputBytes * BYTES_HEADROOM) / FORMATS[format].bytesPerSec) : Infinity
  const target = Math.max(MIN_CHUNK_SEC, Math.min(bySeconds, byBytes))
  return Number.isFinite(target) && durationSec > target ? target : null
}

/** silence_start / silence_end pairs from ffmpeg's silencedetect log; a silence that runs to the end of the file is closed at `durationSec`. */
export function parseSilences(log: string, durationSec: number): Silence[] {
  const out: Silence[] = []
  let open: number | null = null
  for (const line of log.split(/\r?\n/)) {
    const start = /silence_start:\s*(-?[\d.]+)/.exec(line)
    if (start) { open = Math.max(0, Number(start[1])); continue }
    const end = /silence_end:\s*(-?[\d.]+)/.exec(line)
    if (end && open !== null) {
      const to = Number(end[1])
      if (Number.isFinite(to) && to > open) out.push({ start: open, end: to })
      open = null
    }
  }
  if (open !== null && durationSec > open) out.push({ start: open, end: durationSec })
  return out
}

/**
 * Cuts [0, duration) into spans no longer than `target`. Each cut is the middle of the silence nearest to (and not past) the
 * target boundary, searched in the last 40% of the span; with no silence there, the cut is the hard boundary.
 */
export function planSplits(durationSec: number, target: number, silences: Silence[]): Span[] {
  const spans: Span[] = []
  let cursor = 0
  while (durationSec - cursor > target + 1e-6) {
    const boundary = cursor + target
    const from = cursor + target * (1 - CUT_WINDOW)
    let cut = boundary
    for (const silence of silences) {
      const middle = (silence.start + silence.end) / 2
      if (middle >= from && middle <= boundary && middle > cursor + 1 && middle > (cut === boundary ? from : cut)) cut = middle
    }
    spans.push({ start: cursor, end: cut })
    cursor = cut
  }
  spans.push({ start: cursor, end: durationSec })
  return spans
}

export interface PrepareOptions {
  /** The owner's file (audio, or a video whose sound is wanted). */
  inputPath: string
  /** A folder this job owns; chunks and the normalised file live in it until `cleanup`. */
  workDir: string
  model: Pick<StudioModel, "maxInputBytes" | "maxInputSeconds">
  runner?: MediaRunner
  probe?: (path: string) => Promise<AudioInfo>
  signal?: AbortSignal
  preferred?: PrepFormat
}

export interface PreparedAudio {
  chunks: StudioInputAudio[]
  /** Length of the whole input, seconds (null when no probe could tell). */
  totalSec: number | null
  cleanup(): Promise<void>
}

/** Normalises the input and splits it for the model; throws unsupported-media, input-too-long or an internal failure. */
export async function prepareTranscriptAudio(options: PrepareOptions): Promise<PreparedAudio> {
  const runner = options.runner ?? execRunner
  const probe = options.probe ?? probeAudio
  const run = (args: string[]) => withMediaSlot(() => runner("ffmpeg", args, { timeoutMs: MEDIA_TIMEOUT_MS, signal: options.signal }), options.signal)
  const cleanup = () => rm(options.workDir, { recursive: true, force: true })
  try {
    const info = await probe(options.inputPath)
    if (info.hasAudio === false) throw new StudioFailure("unsupported-media", "The file has no audio track")
    if (info.durationSec !== null && info.durationSec > STUDIO_LIMITS.inputMediaSecondsMax) throw new StudioFailure("input-too-long", "The file is longer than Studio transcribes")
    await mkdir(options.workDir, { recursive: true })
    const format = chooseInputFormat(options.model, info.durationSec, options.preferred)
    const spec = FORMATS[format]
    const normalized = join(options.workDir, `normalized.${format}`)
    try {
      await run([...BASE, ...GUARD, ...PROTOCOLS, "-i", options.inputPath, "-vn", "-map", "0:a:0", "-ac", "1", "-ar", "16000", ...spec.codec, ...sizeLimit(), normalized])
    } catch (error) {
      throw new StudioFailure("unsupported-media", cleanProviderText(`The audio could not be read: ${withoutPaths(error instanceof Error ? error.message : String(error))}`))
    }
    // The normalised file's own length is the truth for the offsets (a container's header can be off).
    const normalizedInfo = await probe(normalized)
    const duration = normalizedInfo.durationSec ?? info.durationSec
    const target = duration === null ? null : chunkTargetSeconds(options.model, format, duration)
    if (duration === null && (options.model.maxInputBytes || options.model.maxInputSeconds)) {
      const size = (await stat(normalized)).size
      if (options.model.maxInputBytes && size > options.model.maxInputBytes * BYTES_HEADROOM) throw new StudioFailure("unsupported-media", "The length of the audio could not be read, so it cannot be split")
    }
    if (target === null || duration === null) {
      return { chunks: [{ mime: spec.mime, path: normalized, durationSec: duration, offsetSec: 0 }], totalSec: duration, cleanup }
    }
    const { stderr } = await withMediaSlot(
      () => runner("ffmpeg", ["-hide_banner", "-nostdin", "-nostats", "-loglevel", "info", ...PROTOCOLS, "-i", normalized, "-af", SILENCE_FILTER, "-f", "null", "-"], { timeoutMs: MEDIA_TIMEOUT_MS, signal: options.signal }),
      options.signal,
    )
    const spans = planSplits(duration, target, parseSilences(stderr, duration))
    const chunks: StudioInputAudio[] = []
    for (const [index, span] of spans.entries()) {
      const path = join(options.workDir, `chunk-${String(index).padStart(4, "0")}.${format}`)
      await run([...BASE, ...GUARD, "-ss", span.start.toFixed(3), "-t", (span.end - span.start).toFixed(3), ...PROTOCOLS, "-i", normalized, "-c", "copy", ...sizeLimit(), path])
      chunks.push({ mime: spec.mime, path, durationSec: Math.round((span.end - span.start) * 1000) / 1000, offsetSec: Math.round(span.start * 1000) / 1000 })
    }
    await rm(normalized, { force: true })
    return { chunks, totalSec: duration, cleanup }
  } catch (error) {
    await cleanup().catch(() => {})
    throw error
  }
}

/**
 * One transcript from the pieces of a split file, in order. The adapters already shift each piece's times by the piece's
 * `offsetSec`, so the times here are on the whole file's clock; what is left is to keep them in order: start times never
 * go back (a model's rounding at a seam must not make the list jump), and an end is never before its start.
 */
export function mergeTranscripts(parts: StudioTranscript[], totalSec: number | null): StudioTranscript {
  const segments: StudioTranscript["segments"] = []
  const words: NonNullable<StudioTranscript["words"]> = []
  let haveWords = parts.length > 0
  let lastStart = 0
  let lastWordStart = 0
  const texts: string[] = []
  for (const transcript of parts) {
    for (const segment of transcript.segments) {
      const start = Math.max(lastStart, segment.start)
      lastStart = start
      segments.push({ ...segment, start: round3(start), end: round3(Math.max(start, segment.end)) })
    }
    if (transcript.words) {
      for (const word of transcript.words) {
        const start = Math.max(lastWordStart, word.start)
        lastWordStart = start
        words.push({ ...word, start: round3(start), end: round3(Math.max(start, word.end)) })
      }
    } else if (transcript.text.trim()) haveWords = false
    if (transcript.text.trim()) texts.push(transcript.text.trim())
  }
  const lastEnd = segments.length > 0 ? segments[segments.length - 1]!.end : 0
  return {
    language: parts.find((part) => part.language)?.language ?? null,
    durationSec: totalSec ?? (lastEnd || null),
    text: texts.join(" "),
    segments,
    words: haveWords && words.length > 0 ? words : null,
    truncated: parts.some((part) => part.truncated),
  }
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000
const sizeOf = (t: StudioTranscript): number => Buffer.byteLength(JSON.stringify(t))

/** A transcript that fits the stored size cap: word times are dropped first, then the end of the text is cut (and `truncated` set). */
export function capTranscript(t: StudioTranscript, maxBytes: number = STUDIO_LIMITS.transcriptJsonBytesMax): StudioTranscript {
  if (sizeOf(t) <= maxBytes) return t
  let out: StudioTranscript = { ...t, words: null }
  if (sizeOf(out) <= maxBytes) return out
  // Keep the most leading segments that fit (binary search), with the text of those segments.
  const withSegments = (count: number): StudioTranscript => {
    const kept = t.segments.slice(0, count)
    return { ...t, words: null, truncated: true, segments: kept, text: kept.map((segment) => segment.text.trim()).join(" ") }
  }
  if (t.segments.length > 0) {
    let low = 0
    let high = t.segments.length
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (sizeOf(withSegments(mid)) <= maxBytes) low = mid
      else high = mid - 1
    }
    out = withSegments(low)
    if (sizeOf(out) <= maxBytes) return out
  }
  // No segments (or a text so big that none fit): cut the text itself.
  out = { ...out, truncated: true, segments: out.segments }
  let text = out.text
  while (text.length > 0 && sizeOf({ ...out, text }) > maxBytes) text = text.slice(0, Math.floor(text.length * 0.9))
  return { ...out, text }
}
