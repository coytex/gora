import { describe, expect, it } from "vitest"
import type { StudioTranscript } from "../studio"
import { formatTimestamp, formatTranscript, toPlainText, toSrt, toVtt, transcriptExcerpt, transcriptMime } from "../studio-transcript-format"

const transcript = (patch: Partial<StudioTranscript> = {}): StudioTranscript => ({
  language: "ru", durationSec: 12.5, text: "Привет, мир. Как дела?", words: null, truncated: false,
  segments: [
    { start: 0, end: 2.34, text: "Привет, мир.", speaker: null },
    { start: 2.34, end: 12.5, text: "Как дела?", speaker: null },
  ],
  ...patch,
})

describe("formatTimestamp", () => {
  it("pads and uses the separator", () => {
    expect(formatTimestamp(0)).toBe("00:00:00,000")
    expect(formatTimestamp(2.34)).toBe("00:00:02,340")
    expect(formatTimestamp(61.5, ".")).toBe("00:01:01.500")
  })
  it("rounds once on the total, so a carry never makes .1000 or 60 seconds", () => {
    expect(formatTimestamp(1.9996)).toBe("00:00:02,000")
    expect(formatTimestamp(59.9996)).toBe("00:01:00,000")
    expect(formatTimestamp(3599.9996)).toBe("01:00:00,000")
    expect(formatTimestamp(0.0004)).toBe("00:00:00,000")
    expect(formatTimestamp(0.0005)).toBe("00:00:00,001")
  })
  it("handles three hours and more, and bad input", () => {
    expect(formatTimestamp(3 * 3600)).toBe("03:00:00,000")
    expect(formatTimestamp(3 * 3600 + 25 * 60 + 7.125)).toBe("03:25:07,125")
    expect(formatTimestamp(100 * 3600)).toBe("100:00:00,000")
    expect(formatTimestamp(-5)).toBe("00:00:00,000")
    expect(formatTimestamp(Number.NaN)).toBe("00:00:00,000")
    expect(formatTimestamp(Number.POSITIVE_INFINITY)).toBe("00:00:00,000")
  })
})

describe("toSrt and toVtt", () => {
  it("number the cues from 1 with comma times", () => {
    expect(toSrt(transcript())).toBe("1\n00:00:00,000 --> 00:00:02,340\nПривет, мир.\n\n2\n00:00:02,340 --> 00:00:12,500\nКак дела?\n")
  })
  it("VTT has the header and dot times", () => {
    expect(toVtt(transcript())).toBe("WEBVTT\n\n00:00:00.000 --> 00:00:02.340\nПривет, мир.\n\n00:00:02.340 --> 00:00:12.500\nКак дела?\n")
  })
  it("keep unicode, name speakers, flatten line breaks, skip empty segments", () => {
    const t = transcript({ segments: [
      { start: 0, end: 1, text: "Hello 👋\nthere ", speaker: "Анна" },
      { start: 1, end: 2, text: "   ", speaker: null },
      { start: 2, end: 3, text: "日本語", speaker: "Bob" },
    ] })
    expect(toSrt(t)).toBe("1\n00:00:00,000 --> 00:00:01,000\nАнна: Hello 👋 there\n\n2\n00:00:02,000 --> 00:00:03,000\nBob: 日本語\n")
  })
  it("a VTT cue never contains an arrow", () => {
    expect(toVtt(transcript({ segments: [{ start: 0, end: 1, text: "a --> b", speaker: null }] }))).toContain("a -> b")
  })
  it("an end before the start is lifted to the start; a model without segments gets one cue", () => {
    expect(toSrt(transcript({ segments: [{ start: 5, end: 3, text: "x", speaker: null }] }))).toContain("00:00:05,000 --> 00:00:05,000")
    expect(toSrt(transcript({ segments: [] }))).toBe("1\n00:00:00,000 --> 00:00:12,500\nПривет, мир. Как дела?\n")
    expect(toSrt(transcript({ segments: [], text: "  " }))).toBe("")
  })
  it("a three-hour recording keeps its hours", () => {
    const t = transcript({ durationSec: 3 * 3600, segments: [{ start: 2 * 3600 + 59 * 60 + 59.9996, end: 3 * 3600, text: "end", speaker: null }] })
    expect(toSrt(t)).toContain("03:00:00,000 --> 03:00:00,000")
  })
})

describe("toPlainText", () => {
  it("joins segments by lines; with timestamps each starts with the time", () => {
    expect(toPlainText(transcript())).toBe("Привет, мир.\nКак дела?")
    expect(toPlainText(transcript(), { timestamps: true })).toBe("[00:00:00] Привет, мир.\n[00:00:02] Как дела?")
  })
  it("names a speaker once per turn", () => {
    const t = transcript({ segments: [
      { start: 0, end: 1, text: "a", speaker: "A" }, { start: 1, end: 2, text: "b", speaker: "A" }, { start: 2, end: 3, text: "c", speaker: "B" },
    ] })
    expect(toPlainText(t)).toBe("A: a\nb\nB: c")
  })
  it("without segments it is the text", () => {
    expect(toPlainText(transcript({ segments: [], text: "  whole text " }))).toBe("whole text")
  })
})

describe("excerpt and format", () => {
  it("cuts at a word end with an ellipsis, leaves a short text alone", () => {
    expect(transcriptExcerpt(transcript(), 4000)).toBe("Привет, мир. Как дела?")
    const long = transcript({ text: `${"слово ".repeat(100)}end` })
    const cut = transcriptExcerpt(long, 50)
    expect(cut.endsWith("…")).toBe(true)
    expect(cut.length).toBeLessThanOrEqual(51)
    expect(cut.slice(0, -1).endsWith("слово")).toBe(true)
  })
  it("picks the formatter and the mime type", () => {
    expect(formatTranscript(transcript(), "srt")).toBe(toSrt(transcript()))
    expect(formatTranscript(transcript(), "vtt")).toBe(toVtt(transcript()))
    expect(formatTranscript(transcript(), "txt")).toBe("Привет, мир.\nКак дела?")
    expect(JSON.parse(formatTranscript(transcript(), "json"))).toMatchObject({ language: "ru", truncated: false })
    expect(transcriptMime("srt")).toBe("application/x-subrip")
    expect(transcriptMime("vtt")).toBe("text/vtt")
    expect(transcriptMime("json")).toBe("application/json")
    expect(transcriptMime("txt")).toBe("text/plain")
  })
})
