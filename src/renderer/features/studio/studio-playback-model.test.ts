import { describe, expect, it } from "vitest"
import { createTranslator, type Translate } from "../../../shared/i18n"
import { catalogs } from "../../../shared/i18n/catalogs"
import type { StudioTranscript } from "../../../shared/studio"
import {
  activeSegmentIndex, audioKindOf, audioParamsLine, hasTranscript, matchSegments, mediaFace, requestTitleKey,
  splitByQuery, toMarkdown, transcriptCopyText, transcriptExportBody, transcriptFileName, transcriptParamsLine, viewSegments,
} from "./studio-playback-model"
import { generation } from "./studio-test-fixtures"
import { withStudioParamsDefaults } from "../../../shared/studio"

const translate = createTranslator(catalogs)
const t: Translate = (key, params) => translate("ru", key, params)
const en: Translate = (key, params) => translate("en", key, params)

const transcript = (patch: Partial<StudioTranscript> = {}): StudioTranscript => ({
  language: "ru", durationSec: 65, text: "Привет всем. Начнём встречу.",
  segments: [
    { start: 0, end: 3, text: "Привет всем.", speaker: "A" },
    { start: 3.5, end: 8, text: "Начнём встречу.", speaker: "B" },
    { start: 30, end: 40, text: "ПРИВЕТ ещё раз", speaker: null },
  ],
  words: null, truncated: false, ...patch,
})

describe("mediaFace", () => {
  it("goes by mime first, then by kind", () => {
    expect(mediaFace({ kind: "audio" }, { mime: "audio/mpeg" })).toBe("audio")
    expect(mediaFace({ kind: "video" }, { mime: "video/mp4" })).toBe("video")
    expect(mediaFace({ kind: "image" }, { mime: "image/png" })).toBe("image")
    expect(mediaFace({ kind: "audio" }, { mime: "" })).toBe("audio")
    expect(mediaFace({ kind: "transcript" }, null)).toBe("transcript")
  })
  it("draws a kind or mime it does not know as a file, never a picture", () => {
    expect(mediaFace({ kind: "hologram" as never }, { mime: "application/x-holo" })).toBe("file")
    expect(mediaFace({ kind: "hologram" as never }, { mime: "" })).toBe("file")
    expect(mediaFace({ kind: "image" }, { mime: "application/zip" })).toBe("file")
    expect(mediaFace({ kind: "hologram" as never }, null)).toBe("file")
  })
})

describe("hasTranscript and audioKindOf", () => {
  it("needs a done transcript with text data", () => {
    expect(hasTranscript(generation({ kind: "transcript", transcript: transcript() }))).toBe(true)
    expect(hasTranscript(generation({ kind: "transcript", transcript: null }))).toBe(false)
    expect(hasTranscript(generation({ kind: "transcript", status: "running", transcript: transcript() }))).toBe(false)
    expect(hasTranscript(generation({ kind: "image" }))).toBe(false)
  })
  it("reads only known audio kinds", () => {
    expect(audioKindOf(generation({ params: withStudioParamsDefaults({ audioKind: "music" }) }))).toBe("music")
    expect(audioKindOf(generation({ params: { ...withStudioParamsDefaults(), audioKind: "weird" as never } }))).toBeNull()
  })
})

describe("lines", () => {
  it("describes speech by what the request had", () => {
    const g = generation({ kind: "audio", params: withStudioParamsDefaults({ audioKind: "speech", voice: "irina", language: "ru", speed: 1.25, format: "mp3" }) })
    expect(audioParamsLine(g, { durationSec: 42.4 }, t)).toBe("Озвучка · irina · ru · ×1.25 · mp3 · 0:42")
    expect(audioParamsLine(g, { durationSec: 42.4 }, en)).toContain("Speech")
  })
  it("leaves out a speed of 1 and an unknown length", () => {
    const g = generation({ kind: "audio", params: withStudioParamsDefaults({ audioKind: "sfx", speed: 1 }) })
    expect(audioParamsLine(g, { durationSec: null }, t)).toBe("Звуковой эффект")
  })
  it("describes a transcript", () => {
    expect(transcriptParamsLine(generation({ kind: "transcript", transcript: transcript() }), t)).toBe("Русский · 1:05 · 3 фразы")
    expect(transcriptParamsLine(generation({ kind: "transcript", transcript: null }), t)).toBe("")
  })
  it("titles every request kind", () => {
    expect(requestTitleKey({ kind: "image" })).toBe("studio.request.titleImage")
    expect(requestTitleKey({ kind: "video" })).toBe("studio.request.titleVideo")
    expect(requestTitleKey({ kind: "audio", audioKind: "music" })).toBe("studio.request.titleMusic")
    expect(requestTitleKey({ kind: "audio", audioKind: "sfx" })).toBe("studio.request.titleSound")
    expect(requestTitleKey({ kind: "audio", audioKind: null })).toBe("studio.request.titleSpeech")
    expect(requestTitleKey({ kind: "transcript" })).toBe("studio.request.titleTranscript")
  })
})

describe("segments", () => {
  it("turns a transcript with only text into one segment, and an empty one into none", () => {
    expect(viewSegments(transcript({ segments: [] }))).toEqual([{ start: 0, end: 65, text: "Привет всем. Начнём встречу.", speaker: null }])
    expect(viewSegments(transcript({ segments: [], text: "  " }))).toEqual([])
  })
  it("searches without regard to case, in any alphabet", () => {
    const segments = transcript().segments
    expect(matchSegments(segments, "")).toEqual([0, 1, 2])
    expect(matchSegments(segments, "привет")).toEqual([0, 2])
    expect(matchSegments(segments, "zzz")).toEqual([])
  })
  it("finds the segment being spoken", () => {
    const segments = transcript().segments
    expect(activeSegmentIndex(segments, -1)).toBe(-1)
    expect(activeSegmentIndex(segments, 0)).toBe(0)
    expect(activeSegmentIndex(segments, 3.4)).toBe(0)
    expect(activeSegmentIndex(segments, 3.5)).toBe(1)
    expect(activeSegmentIndex(segments, 29)).toBe(1)
    expect(activeSegmentIndex(segments, 999)).toBe(2)
    expect(activeSegmentIndex([], 5)).toBe(-1)
    expect(activeSegmentIndex(segments, Number.NaN)).toBe(-1)
  })
  it("splits text around the hits", () => {
    expect(splitByQuery("Привет, привет", "ПРИВЕТ")).toEqual(["", "Привет", ", ", "привет", ""])
    expect(splitByQuery("abc", " ")).toEqual(["abc"])
    expect(splitByQuery("abc", "x")).toEqual(["abc"])
  })
})

describe("exports", () => {
  it("writes srt, vtt, txt and markdown with their own types", () => {
    const srt = transcriptExportBody(transcript(), "srt", "Встреча")
    expect(srt.extension).toBe("srt")
    expect(srt.body).toContain("00:00:03,500 --> 00:00:08,000")
    expect(transcriptExportBody(transcript(), "vtt", "x").body.startsWith("WEBVTT")).toBe(true)
    expect(transcriptExportBody(transcript(), "txt", "x").mime).toBe("text/plain")
    const md = transcriptExportBody(transcript(), "md", "Встреча\nо планах")
    expect(md.mime).toContain("markdown")
    expect(md.body.split("\n")[0]).toBe("# Встреча о планах")
    expect(md.body).toContain("**0:03** *B:* Начнём встречу.")
  })
  it("marks no times in markdown or copy when the model gave none", () => {
    const plain = transcript({ segments: [] })
    expect(toMarkdown(plain, "T")).not.toContain("**")
    expect(transcriptCopyText(plain)).toBe("Привет всем. Начнём встречу.")
    expect(transcriptCopyText(transcript())).toContain("[00:00:03]")
  })
  it("names files by the day of the job", () => {
    expect(transcriptFileName(new Date(2026, 10, 27, 14, 5).getTime(), "srt")).toBe("gora-transcript-20261127-1405.srt")
  })
})
