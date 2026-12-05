import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { STUDIO_LIMITS, type StudioTranscript } from "../../../../shared/studio"
import type { MediaRunner } from "../../media-process/ffmpeg"
import { capTranscript, chooseInputFormat, chunkTargetSeconds, mergeTranscripts, parseSilences, planSplits, prepareTranscriptAudio } from "../audio-prep"

describe("parseSilences", () => {
  it("pairs silence_start and silence_end lines, and closes a silence that runs to the end", () => {
    const log = [
      "[silencedetect @ 0x1] silence_start: 12.5",
      "[silencedetect @ 0x1] silence_end: 13.7 | silence_duration: 1.2",
      "noise line",
      "[silencedetect @ 0x1] silence_start: 59.0",
    ].join("\n")
    expect(parseSilences(log, 60)).toEqual([{ start: 12.5, end: 13.7 }, { start: 59, end: 60 }])
  })

  it("ignores an end without a start and a negative start", () => {
    expect(parseSilences("silence_end: 4.0 | silence_duration: 4\nsilence_start: -0.02\nsilence_end: 1.0", 10)).toEqual([{ start: 0, end: 1 }])
  })
})

describe("planSplits", () => {
  it("returns one span when the file fits", () => {
    expect(planSplits(50, 60, [])).toEqual([{ start: 0, end: 50 }])
  })

  it("cuts at the silence nearest to the target boundary, inside the last 40% of the chunk", () => {
    const silences = [{ start: 20, end: 21 }, { start: 52, end: 54 }, { start: 58, end: 59 }, { start: 70, end: 72 }]
    const spans = planSplits(100, 60, silences)
    expect(spans[0]).toEqual({ start: 0, end: 58.5 })
    expect(spans[1]).toEqual({ start: 58.5, end: 100 })
  })

  it("falls back to the hard boundary when there is no silence in the window", () => {
    expect(planSplits(150, 60, [{ start: 10, end: 11 }])).toEqual([{ start: 0, end: 60 }, { start: 60, end: 120 }, { start: 120, end: 150 }])
  })

  it("covers the whole file with no gap and no overlap, every span within the target", () => {
    const silences = Array.from({ length: 40 }, (_, i) => ({ start: i * 23 + 5, end: i * 23 + 6.2 }))
    const spans = planSplits(900, 100, silences)
    expect(spans[0]!.start).toBe(0)
    expect(spans[spans.length - 1]!.end).toBe(900)
    for (const [i, span] of spans.entries()) {
      expect(span.end - span.start).toBeLessThanOrEqual(100 + 1e-6)
      expect(span.end).toBeGreaterThan(span.start)
      if (i > 0) expect(span.start).toBe(spans[i - 1]!.end)
    }
  })
})

describe("input format and chunk size", () => {
  it("uses wav unless it cannot fit the model's byte limit, then mp3", () => {
    expect(chooseInputFormat({ maxInputBytes: null }, 3600)).toBe("wav")
    expect(chooseInputFormat({ maxInputBytes: 25 * 1024 ** 2 }, 600)).toBe("wav")
    expect(chooseInputFormat({ maxInputBytes: 25 * 1024 ** 2 }, 2400)).toBe("mp3")
    expect(chooseInputFormat({ maxInputBytes: 25 * 1024 ** 2 }, null)).toBe("wav")
  })

  it("derives the chunk length from the seconds and bytes limits, or none when the file fits", () => {
    expect(chunkTargetSeconds({ maxInputBytes: null, maxInputSeconds: null }, "wav", 99_999)).toBeNull()
    expect(chunkTargetSeconds({ maxInputBytes: null, maxInputSeconds: 600 }, "wav", 500)).toBeNull()
    expect(chunkTargetSeconds({ maxInputBytes: null, maxInputSeconds: 600 }, "wav", 1500)).toBe(600)
    // 25 MiB of mp3 at 6 kB/s, with headroom.
    expect(chunkTargetSeconds({ maxInputBytes: 25 * 1024 ** 2, maxInputSeconds: null }, "mp3", 7200)).toBe(Math.floor((25 * 1024 ** 2 * 0.9) / 6000))
  })
})

describe("prepareTranscriptAudio", () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "gora-prep-")) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  /** A fake ffmpeg: writes the output file it is asked for, and answers the silence pass from `silenceLog`. */
  const fake = (silenceLog = "") => {
    const calls: string[][] = []
    const runner: MediaRunner = async (_binary, args) => {
      calls.push(args)
      if (args.includes("null")) return { stdout: "", stderr: silenceLog }
      await writeFile(args[args.length - 1]!, "audio")
      return { stdout: "", stderr: "" }
    }
    return { runner, calls }
  }

  it("normalises to 16 kHz mono and returns one chunk when the model takes the whole file", async () => {
    const { runner, calls } = fake()
    const prepared = await prepareTranscriptAudio({
      inputPath: join(dir, "in.mp4"), workDir: join(dir, "work"), model: { maxInputBytes: null, maxInputSeconds: null }, runner,
      probe: async () => ({ durationSec: 120, hasAudio: true, hasVideo: true }),
    })
    expect(prepared.chunks).toHaveLength(1)
    expect(prepared.chunks[0]).toMatchObject({ mime: "audio/wav", durationSec: 120, offsetSec: 0 })
    expect(prepared.totalSec).toBe(120)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual(expect.arrayContaining(["-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le"]))
    expect((await stat(prepared.chunks[0]!.path)).isFile()).toBe(true)
    await prepared.cleanup()
    await expect(readdir(join(dir, "work"))).rejects.toThrow()
  })

  it("splits at silences when the model's limit is exceeded and reports each chunk's offset", async () => {
    const { runner, calls } = fake("silence_start: 570\nsilence_end: 572 | silence_duration: 2\nsilence_start: 1150\nsilence_end: 1152 | silence_duration: 2")
    const prepared = await prepareTranscriptAudio({
      inputPath: join(dir, "in.mp3"), workDir: join(dir, "work"), model: { maxInputBytes: null, maxInputSeconds: 600 }, runner,
      probe: async () => ({ durationSec: 1500, hasAudio: true, hasVideo: false }),
    })
    expect(prepared.chunks.map((chunk) => chunk.offsetSec)).toEqual([0, 571, 1151])
    const lengths = prepared.chunks.map((chunk) => chunk.durationSec!)
    expect(lengths.reduce((a, b) => a + b, 0)).toBeCloseTo(1500, 2)
    expect(lengths.every((length) => length <= 600)).toBe(true)
    // normalise, silence pass, three cuts.
    expect(calls).toHaveLength(5)
    expect(calls[1]).toEqual(expect.arrayContaining(["-af", "-f", "null"]))
    expect(calls[2]).toEqual(expect.arrayContaining(["-ss", "0.000", "-c", "copy"]))
    await prepared.cleanup()
  })

  it("refuses a file without sound, and one that is longer than Studio transcribes", async () => {
    const { runner } = fake()
    const base = { inputPath: join(dir, "in.mp4"), workDir: join(dir, "work"), model: { maxInputBytes: null, maxInputSeconds: null }, runner }
    await expect(prepareTranscriptAudio({ ...base, probe: async () => ({ durationSec: 10, hasAudio: false, hasVideo: true }) })).rejects.toMatchObject({ code: "unsupported-media" })
    await expect(prepareTranscriptAudio({ ...base, probe: async () => ({ durationSec: STUDIO_LIMITS.inputMediaSecondsMax + 1, hasAudio: true, hasVideo: false }) })).rejects.toMatchObject({ code: "input-too-long" })
    await expect(readdir(join(dir, "work"))).rejects.toThrow()
  })

  it("reports an unreadable file as unsupported media and removes its work folder", async () => {
    const runner: MediaRunner = async () => { throw new Error("ffmpeg failed: Invalid data found") }
    await expect(prepareTranscriptAudio({
      inputPath: join(dir, "in.bin"), workDir: join(dir, "work"), model: { maxInputBytes: null, maxInputSeconds: null }, runner,
      probe: async () => ({ durationSec: 10, hasAudio: null, hasVideo: null }),
    })).rejects.toMatchObject({ code: "unsupported-media" })
    await expect(readdir(join(dir, "work"))).rejects.toThrow()
  })
})

const transcript = (over: Partial<StudioTranscript> = {}): StudioTranscript => ({ language: "ru", durationSec: 10, text: "a b", segments: [], words: null, truncated: false, ...over })

describe("mergeTranscripts", () => {
  it("joins the pieces in order with non-decreasing times, joined text and the first language", () => {
    const merged = mergeTranscripts([
      transcript({ language: null, text: "один два", segments: [{ start: 0, end: 4, text: "один два", speaker: null }], words: [{ start: 0, end: 2, word: "один" }, { start: 2, end: 4, word: "два" }] }),
      // A model's rounding at the seam: this segment starts before the previous one's start.
      transcript({ language: "ru", text: "три", segments: [{ start: 3.9, end: 3.95, text: "три", speaker: null }], words: [{ start: 3.9, end: 3.95, word: "три" }] }),
    ], 20)
    expect(merged.text).toBe("один два три")
    expect(merged.language).toBe("ru")
    expect(merged.durationSec).toBe(20)
    const starts = merged.segments.map((segment) => segment.start)
    expect(starts).toEqual([...starts].sort((a, b) => a - b))
    expect(merged.segments[1]!.start).toBe(3.9)
    expect(merged.words).toHaveLength(3)
    for (const segment of merged.segments) expect(segment.end).toBeGreaterThanOrEqual(segment.start)
  })

  it("drops word times when one piece has none, and keeps the truncated flag", () => {
    const merged = mergeTranscripts([
      transcript({ text: "x", words: [{ start: 0, end: 1, word: "x" }] }),
      transcript({ text: "y", words: null, truncated: true }),
    ], null)
    expect(merged.words).toBeNull()
    expect(merged.truncated).toBe(true)
  })

  it("never lets a time go back across the pieces", () => {
    const merged = mergeTranscripts([
      transcript({ segments: [{ start: 10, end: 12, text: "a", speaker: null }] }),
      transcript({ segments: [{ start: 9.5, end: 9.8, text: "b", speaker: null }] }),
    ], null)
    expect(merged.segments[1]).toMatchObject({ start: 10, end: 10 })
  })
})

describe("capTranscript", () => {
  const big = (n: number) => transcript({
    text: Array.from({ length: n }, (_, i) => `слово${i}`).join(" "),
    segments: Array.from({ length: n }, (_, i) => ({ start: i, end: i + 1, text: `слово${i}`, speaker: null })),
    words: Array.from({ length: n }, (_, i) => ({ start: i, end: i + 1, word: `слово${i}` })),
  })

  it("leaves a transcript that fits alone", () => {
    const t = big(5)
    expect(capTranscript(t)).toBe(t)
  })

  it("drops the word times first", () => {
    const t = big(400)
    const limit = Buffer.byteLength(JSON.stringify({ ...t, words: null })) + 10
    const capped = capTranscript(t, limit)
    expect(capped.words).toBeNull()
    expect(capped.text).toBe(t.text)
    expect(capped.truncated).toBe(false)
  })

  it("then keeps the leading segments that fit, and says it was truncated", () => {
    const t = big(400)
    const limit = Math.floor(Buffer.byteLength(JSON.stringify({ ...t, words: null })) / 2)
    const capped = capTranscript(t, limit)
    expect(Buffer.byteLength(JSON.stringify(capped))).toBeLessThanOrEqual(limit)
    expect(capped.truncated).toBe(true)
    expect(capped.segments.length).toBeGreaterThan(0)
    expect(capped.segments.length).toBeLessThan(400)
    expect(capped.text.startsWith("слово0 слово1")).toBe(true)
  })

  it("cuts the text itself when there are no segments", () => {
    const t = transcript({ text: "й".repeat(10_000), segments: [], words: null })
    const capped = capTranscript(t, 3000)
    expect(Buffer.byteLength(JSON.stringify(capped))).toBeLessThanOrEqual(3000)
    expect(capped.truncated).toBe(true)
    expect(capped.text.length).toBeGreaterThan(0)
  })

  it("holds the real 5 MB cap", () => {
    const capped = capTranscript(transcript({ text: "x".repeat(STUDIO_LIMITS.transcriptJsonBytesMax * 2), segments: [], words: null }))
    expect(Buffer.byteLength(JSON.stringify(capped))).toBeLessThanOrEqual(STUDIO_LIMITS.transcriptJsonBytesMax)
    expect(capped.truncated).toBe(true)
  })
})
