/**
 * Студия, the logic of the results without React: what kind of face a tile or the viewer gets, the lines that describe an
 * audio result, and what the transcript view does with its segments (search, the active one, the exports). Pure, so the
 * components only draw what these functions return.
 */
import type { Translate } from "../../../shared/i18n"
import {
  STUDIO_AUDIO_KINDS,
  type StudioAudioKind,
  type StudioGeneration,
  type StudioKind,
  type StudioOutput,
  type StudioTranscript,
  type StudioTranscriptSegment,
} from "../../../shared/studio"
import { formatTranscript, toPlainText, transcriptMime, type StudioTranscriptFormat } from "../../../shared/studio-transcript-format"
import { formatClock, languageName } from "./studio-model"

/** How a result is drawn. A kind this build does not know is a plain file (never a broken picture). */
export type StudioMediaFace = "image" | "video" | "audio" | "transcript" | "file"

export function mediaFace(generation: Pick<StudioGeneration, "kind">, output: Pick<StudioOutput, "mime"> | null): StudioMediaFace {
  const kind: string = generation.kind
  if (!output) return kind === "transcript" ? "transcript" : "file"
  const mime = output.mime?.toLowerCase() ?? ""
  if (mime.startsWith("audio/")) return "audio"
  if (mime.startsWith("video/")) return "video"
  if (mime.startsWith("image/")) return "image"
  // No usable mime: the kind decides, and only the kinds that have a face.
  if (!mime) return kind === "audio" ? "audio" : kind === "video" ? "video" : kind === "image" ? "image" : "file"
  return "file"
}

/** A finished transcript has no file: its tile and viewer come from the generation itself. */
export const hasTranscript = (generation: Pick<StudioGeneration, "kind" | "status" | "transcript">): boolean =>
  (generation.kind as string) === "transcript" && generation.status === "done" && Boolean(generation.transcript)

export function audioKindOf(generation: Pick<StudioGeneration, "params">): StudioAudioKind | null {
  const value = generation.params?.audioKind
  return value && (STUDIO_AUDIO_KINDS as readonly string[]).includes(value) ? value : null
}

const kindKey = (kind: StudioKind | string): string => `studio.kind.${kind}`
export const audioKindLabel = (audioKind: StudioAudioKind | null, t: Translate): string => t(audioKind ? `studio.audioKind.${audioKind}` : kindKey("audio"))

/** «Озвучка · ru · ×1.2 · mp3 · 0:42»: only what the request and the result have. */
export function audioParamsLine(generation: Pick<StudioGeneration, "params" | "kind">, output: Pick<StudioOutput, "durationSec"> | null, t: Translate): string {
  const p = generation.params
  const parts: string[] = []
  const audioKind = audioKindOf(generation)
  if (audioKind) parts.push(t(`studio.audioKind.${audioKind}`))
  if (p?.voice) parts.push(p.voice)
  if (p?.language) parts.push(p.language)
  if (p?.speed && p.speed !== 1) parts.push(t("studioPlayback.viewer.speedValue", { speed: String(p.speed) }))
  if (p?.format) parts.push(p.format)
  const length = output?.durationSec ?? p?.duration ?? null
  if (length) parts.push(formatClock(Math.round(length)))
  return parts.join(" · ")
}

/** «Русский · 12:05 · 76 фраз»: what a transcript knows about itself. */
export function transcriptParamsLine(generation: Pick<StudioGeneration, "params" | "transcript">, t: Translate, locale = "ru"): string {
  const transcript = generation.transcript
  const parts: string[] = []
  const language = transcript?.language ?? generation.params?.language ?? null
  if (language) { const name = languageName(language, locale); parts.push(name.charAt(0).toLocaleUpperCase(locale) + name.slice(1)) }
  const seconds = transcript?.durationSec ?? generation.params?.inputSeconds ?? null
  if (seconds) parts.push(formatClock(Math.round(seconds)))
  if (transcript?.segments.length) parts.push(t("studioPlayback.transcript.segmentCount", { count: transcript.segments.length }))
  return parts.join(" · ")
}

/** The line an agent's request shows for audio and transcript jobs (pictures and videos keep their own line). */
export function requestAudioParamsLine(
  request: { kind: StudioKind; audioKind?: StudioAudioKind | null; params: { voice?: string | null; language?: string | null; chars?: number | null; audioSeconds?: number | null; duration: number | null } },
  t: Translate,
): string {
  const p = request.params
  const parts: string[] = []
  if (request.kind === "audio" && request.audioKind) parts.push(t(`studio.audioKind.${request.audioKind}`))
  if (p.voice) parts.push(p.voice)
  if (p.language) parts.push(p.language)
  if (p.chars) parts.push(t("studioPlayback.request.chars", { count: p.chars }))
  if (p.audioSeconds) parts.push(formatClock(Math.round(p.audioSeconds)))
  else if (p.duration) parts.push(t("studio.form.seconds", { count: p.duration }))
  return parts.join(" · ")
}

/** The request card's title key for every kind. */
export function requestTitleKey(request: { kind: StudioKind; audioKind?: StudioAudioKind | null }): string {
  if (request.kind === "video") return "studio.request.titleVideo"
  if (request.kind === "transcript") return "studio.request.titleTranscript"
  if (request.kind === "audio") return request.audioKind === "music" ? "studio.request.titleMusic" : request.audioKind === "sfx" ? "studio.request.titleSound" : "studio.request.titleSpeech"
  return "studio.request.titleImage"
}

// ── The transcript ───────────────────────────────────────────────────────

/** The segments to show: a transcript that has only text becomes one segment, so the view never is empty for it. */
export function viewSegments(transcript: StudioTranscript): StudioTranscriptSegment[] {
  if (transcript.segments.length > 0) return transcript.segments
  const text = transcript.text.trim()
  return text ? [{ start: 0, end: transcript.durationSec ?? 0, text, speaker: null }] : []
}

/** Indexes of the segments that hold `query` (all of them for an empty query). Case-insensitive, Unicode-aware. */
export function matchSegments(segments: readonly StudioTranscriptSegment[], query: string): number[] {
  const needle = query.trim().toLocaleLowerCase()
  const all = segments.map((_s, index) => index)
  if (!needle) return all
  return all.filter((index) => segments[index]!.text.toLocaleLowerCase().includes(needle))
}

/** The segment being spoken at `time`: the last one that has started (-1 before the first). Segments are in time order. */
export function activeSegmentIndex(segments: readonly StudioTranscriptSegment[], time: number): number {
  if (!Number.isFinite(time) || segments.length === 0 || time < segments[0]!.start) return -1
  let low = 0
  let high = segments.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (segments[mid]!.start <= time) low = mid
    else high = mid - 1
  }
  return low
}

/** Text split into [before, hit, after, hit, …] around every occurrence of `query` (odd indexes are hits). */
export function splitByQuery(text: string, query: string): string[] {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return [text]
  const lower = text.toLocaleLowerCase()
  // Lower-casing can change a string's length for a few characters: then offsets would shift, so no highlight.
  if (lower.length !== text.length) return [text]
  const parts: string[] = []
  let from = 0
  for (;;) {
    const at = lower.indexOf(needle, from)
    if (at < 0) break
    parts.push(text.slice(from, at), text.slice(at, at + needle.length))
    from = at + needle.length
  }
  parts.push(text.slice(from))
  return parts
}

export const TRANSCRIPT_EXPORTS = ["txt", "srt", "vtt", "md"] as const
export type TranscriptExportFormat = (typeof TRANSCRIPT_EXPORTS)[number]

/** Markdown: a heading, then one paragraph per segment with its time and speaker. */
export function toMarkdown(transcript: StudioTranscript, title: string): string {
  const lines = [`# ${title.replace(/\s+/g, " ").trim() || "Transcript"}`, ""]
  const segments = viewSegments(transcript)
  const timed = transcript.segments.length > 0
  for (const segment of segments) {
    const stamp = timed ? `**${formatClock(Math.floor(segment.start))}** ` : ""
    const speaker = segment.speaker ? `*${segment.speaker}:* ` : ""
    lines.push(`${stamp}${speaker}${segment.text.trim()}`, "")
  }
  return lines.join("\n")
}

export function transcriptExportBody(transcript: StudioTranscript, format: TranscriptExportFormat, title: string): { body: string; mime: string; extension: string } {
  if (format === "md") return { body: toMarkdown(transcript, title), mime: "text/markdown;charset=utf-8", extension: "md" }
  const f: StudioTranscriptFormat = format
  return { body: formatTranscript(transcript, f), mime: transcriptMime(f), extension: f }
}

/** «Скопировать всё»: the text, with a clock before each fragment when the transcript has timing. */
export const transcriptCopyText = (transcript: StudioTranscript): string => toPlainText(transcript, { timestamps: transcript.segments.length > 0 })

/** gora-transcript-20261127-1405.srt */
export function transcriptFileName(createdAt: number, extension: string): string {
  const d = new Date(createdAt)
  const two = (n: number) => String(n).padStart(2, "0")
  return `gora-transcript-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.${extension}`
}
