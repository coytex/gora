/**
 * Студия: a transcript as text. Pure functions, shared by the renderer (Blob download, copy) and the agent tool (file written
 * for the chat). Times are rounded to whole milliseconds once, on the total, so a carry never produces ".1000" or "60".
 */
import type { StudioTranscript } from "./studio"

export const STUDIO_TRANSCRIPT_FORMATS = ["txt", "srt", "vtt", "json"] as const
export type StudioTranscriptFormat = (typeof STUDIO_TRANSCRIPT_FORMATS)[number]

const pad = (value: number, width: number): string => String(value).padStart(width, "0")

/** `HH:MM:SS<sep>mmm`. Hours grow past 99 instead of wrapping. Negative and non-finite times count as 0. */
export function formatTimestamp(seconds: number, separator: "," | "." = ","): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 0
  const ms = total % 1000
  const whole = Math.floor(total / 1000)
  return `${pad(Math.floor(whole / 3600), 2)}:${pad(Math.floor((whole % 3600) / 60), 2)}:${pad(whole % 60, 2)}${separator}${pad(ms, 3)}`
}

interface Cue { start: number; end: number; text: string; speaker: string | null }

function cues(transcript: StudioTranscript): Cue[] {
  const found: Cue[] = []
  for (const segment of transcript.segments) {
    const text = segment.text.replace(/\s*\n\s*/g, " ").trim()
    if (!text) continue
    const start = Number.isFinite(segment.start) ? Math.max(0, segment.start) : 0
    const end = Number.isFinite(segment.end) ? Math.max(start, segment.end) : start
    found.push({ start, end, text, speaker: segment.speaker || null })
  }
  // A model that gave no segments still has a text: one cue over the whole recording.
  if (found.length === 0 && transcript.text.trim()) found.push({ start: 0, end: Math.max(0, transcript.durationSec ?? 0), text: transcript.text.trim(), speaker: null })
  return found
}

const labelled = (cue: Cue): string => (cue.speaker ? `${cue.speaker}: ${cue.text}` : cue.text)

/** SubRip. Empty segments are skipped; cues are numbered from 1. */
export function toSrt(transcript: StudioTranscript): string {
  return cues(transcript).map((cue, index) => `${index + 1}\n${formatTimestamp(cue.start, ",")} --> ${formatTimestamp(cue.end, ",")}\n${labelled(cue)}\n`).join("\n")
}

/** WebVTT. A "-->" inside a cue's text would end the cue early, so it is shown as "->". */
export function toVtt(transcript: StudioTranscript): string {
  const body = cues(transcript).map((cue) => `${formatTimestamp(cue.start, ".")} --> ${formatTimestamp(cue.end, ".")}\n${labelled(cue).replace(/-->/g, "->")}\n`).join("\n")
  return `WEBVTT\n\n${body}`
}

/** Plain text. With `timestamps` each segment starts with `[HH:MM:SS]`; speakers are named when the model told them apart. */
export function toPlainText(transcript: StudioTranscript, options: { timestamps?: boolean } = {}): string {
  const hasSegments = transcript.segments.some((segment) => segment.text.trim())
  if (!hasSegments) return transcript.text.trim()
  const lines: string[] = []
  let speaker: string | null = null
  for (const cue of cues(transcript)) {
    const stamp = options.timestamps ? `[${formatTimestamp(cue.start, ".").slice(0, 8)}] ` : ""
    const label = cue.speaker && cue.speaker !== speaker ? `${cue.speaker}: ` : ""
    speaker = cue.speaker
    lines.push(`${stamp}${label}${cue.text}`)
  }
  return lines.join("\n")
}

/** The first `max` characters of the text, cut at a word end where it can, with an ellipsis when something was left out. */
export function transcriptExcerpt(transcript: StudioTranscript, max = 4000): string {
  const text = transcript.text.trim()
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const space = cut.lastIndexOf(" ")
  return `${(space > max * 0.8 ? cut.slice(0, space) : cut).trimEnd()}…`
}

export function formatTranscript(transcript: StudioTranscript, format: StudioTranscriptFormat): string {
  switch (format) {
    case "srt": return toSrt(transcript)
    case "vtt": return toVtt(transcript)
    case "json": return JSON.stringify(transcript, null, 2)
    case "txt": return toPlainText(transcript, { timestamps: false })
  }
}

export const transcriptMime = (format: StudioTranscriptFormat): string =>
  format === "json" ? "application/json" : format === "vtt" ? "text/vtt" : format === "srt" ? "application/x-subrip" : "text/plain"
