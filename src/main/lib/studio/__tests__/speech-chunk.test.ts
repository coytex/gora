import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { MediaRunner } from "../../media-process/ffmpeg"
import { concatAudioFiles, splitSpeechText } from "../speech-chunk"

const words = (text: string) => text.split(/\s+/).filter(Boolean)

describe("splitSpeechText", () => {
  it("returns a short text as it is, and nothing for an empty one", () => {
    expect(splitSpeechText("Hello there.", 100)).toEqual(["Hello there."])
    expect(splitSpeechText("   ", 100)).toEqual([])
  })

  it("cuts at sentence ends, packs sentences up to the limit and never splits a sentence that fits", () => {
    const text = "First sentence here. Second one follows! Is a third? Yes, a fourth."
    const pieces = splitSpeechText(text, 45)
    expect(pieces.every((piece) => piece.length <= 45)).toBe(true)
    expect(pieces).toEqual(["First sentence here. Second one follows!", "Is a third? Yes, a fourth."])
    expect(words(pieces.join(" "))).toEqual(words(text))
  })

  it("splits Russian text and keeps every word, in order", () => {
    const text = "Привет, мир. Это длинный русский текст для проверки! Он состоит из нескольких предложений… И ещё одного, последнего."
    const pieces = splitSpeechText(text, 40)
    expect(pieces.length).toBeGreaterThan(2)
    expect(pieces.every((piece) => piece.length <= 40)).toBe(true)
    expect(words(pieces.join(" "))).toEqual(words(text))
  })

  it("cuts an over-long sentence at clauses, then at words, then hard", () => {
    const clauses = "alpha beta gamma, delta epsilon zeta, eta theta iota"
    expect(splitSpeechText(clauses, 25)).toEqual(["alpha beta gamma,", "delta epsilon zeta,", "eta theta iota"])
    const noPunctuation = "one two three four five six seven eight"
    const pieces = splitSpeechText(noPunctuation, 12)
    expect(pieces.every((piece) => piece.length <= 12)).toBe(true)
    expect(words(pieces.join(" "))).toEqual(words(noPunctuation))
    const hard = splitSpeechText("x".repeat(25), 10)
    expect(hard).toEqual(["x".repeat(10), "x".repeat(10), "x".repeat(5)])
  })

  it("treats a paragraph break as a place to cut first", () => {
    const pieces = splitSpeechText("Para one ends here.\n\nPara two starts here and goes on.", 30)
    expect(pieces[0]).toBe("Para one ends here.")
    expect(pieces.every((piece) => piece.length <= 30)).toBe(true)
  })

  it("handles a 12,000-character text within the limit", () => {
    const sentence = "Это одно из предложений длинного текста, которое повторяется. "
    const text = sentence.repeat(Math.ceil(12_000 / sentence.length)).trim()
    const pieces = splitSpeechText(text, 4000)
    expect(pieces.length).toBeGreaterThanOrEqual(3)
    expect(pieces.every((piece) => piece.length <= 4000)).toBe(true)
    expect(words(pieces.join(" "))).toEqual(words(text))
  })
})

describe("concatAudioFiles", () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "gora-speech-")) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  it("runs ffmpeg's concat demuxer over a list of the pieces, in order, and removes the list", async () => {
    const calls: string[][] = []
    const runner: MediaRunner = async (binary, args) => {
      calls.push([binary, ...args])
      const listPath = args[args.indexOf("-i") + 1]!
      const list = await readFile(listPath, "utf8")
      expect(list).toBe(`file '${dir}/a'\nfile '${dir}/b'\n`)
      await writeFile(args[args.length - 1]!, "joined")
      return { stdout: "", stderr: "" }
    }
    const out = join(dir, "out.mp3")
    await concatAudioFiles([join(dir, "a"), join(dir, "b")], out, { runner })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.slice(0, 1)).toEqual(["ffmpeg"])
    expect(calls[0]).toEqual(expect.arrayContaining(["-f", "concat", "-safe", "0"]))
    expect(await readFile(out, "utf8")).toBe("joined")
    await expect(readFile(`${out}.list.txt`)).rejects.toThrow()
  })

  it("reports a failed join as a failure and leaves no output", async () => {
    const out = join(dir, "out.mp3")
    const runner: MediaRunner = async () => { throw new Error("ffmpeg failed: boom at /srv/gora/tmp/studio-1/out.mp3.list.txt") }
    // Its own code (the owner gets a Russian line), and no path of the server in the text kept for «Подробности».
    const failure = (await concatAudioFiles([join(dir, "a")], out, { runner }).then(() => null, (error: unknown) => error)) as { code: string; message: string }
    expect(failure).toMatchObject({ code: "speech-join-failed" })
    expect(failure.message).not.toContain("/srv/gora")
    expect(failure.message).toContain("boom")
    await expect(readFile(out)).rejects.toThrow()
  })

  it("refuses to join nothing", async () => {
    await expect(concatAudioFiles([], join(dir, "o.mp3"), { runner: async () => ({ stdout: "", stderr: "" }) })).rejects.toMatchObject({ code: "internal" })
  })
})
