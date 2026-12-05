import { execFileSync } from "node:child_process"
import { mkdtemp, open, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { acceptsMime } from "../download"
import { EXTENSION_BY_MIME, probeAudio, sniffAudioMime, sniffMime } from "../media"

const ascii = (text: string, pad = 32) => Buffer.concat([Buffer.from(text, "latin1"), Buffer.alloc(pad)])

describe("audio sniffing", () => {
  it("recognizes mp3 by an ID3 tag and by a frame sync (MPEG 1, 2 and 2.5, layer III)", () => {
    expect(sniffMime(ascii("ID3\u0004\u0000"))).toBe("audio/mpeg")
    for (const second of [0xfb, 0xfa, 0xf3, 0xf2, 0xe3]) expect(sniffMime(Buffer.from([0xff, second, 0x90, 0x00, 0, 0]))).toBe("audio/mpeg")
  })

  it("does not take a JPEG or a reserved MPEG header for mp3", () => {
    expect(sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe("image/jpeg")
    // Version bits 01 are reserved; layer bits 00 with a sync is ADTS or garbage.
    expect(sniffAudioMime(Buffer.from([0xff, 0xea, 0x90, 0]))).toBeNull()
    expect(sniffMime(Buffer.from([0xff, 0x00, 0, 0]))).toBeNull()
  })

  it("recognizes wav, ogg, flac and an ADTS aac stream", () => {
    expect(sniffMime(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt ")]))).toBe("audio/wav")
    expect(sniffMime(ascii("OggS\u0000\u0002"))).toBe("audio/ogg")
    expect(sniffMime(ascii("fLaC\u0000"))).toBe("audio/flac")
    expect(sniffMime(Buffer.from([0xff, 0xf1, 0x50, 0x80, 0, 0]))).toBe("audio/aac")
  })

  it("tells an m4a by its brand and still calls other ISO files video", () => {
    expect(sniffMime(Buffer.concat([Buffer.alloc(4), Buffer.from("ftypM4A "), Buffer.alloc(8)]))).toBe("audio/mp4")
    expect(sniffMime(Buffer.concat([Buffer.alloc(4), Buffer.from("ftypisom"), Buffer.alloc(8)]))).toBe("video/mp4")
    expect(sniffMime(Buffer.concat([Buffer.alloc(4), Buffer.from("ftypqt  "), Buffer.alloc(8)]))).toBe("video/quicktime")
  })

  it("keeps webm audio reading as a webm container, for the caller to relabel after a probe", () => {
    expect(sniffMime(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0]))).toBe("video/webm")
  })

  it("does not take a WebP for a wav, nor text for audio", () => {
    expect(sniffMime(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]))).toBe("image/webp")
    expect(sniffMime(Buffer.from("<html>not audio</html>"))).toBeNull()
  })

  it("has a file extension for every stored audio type", () => {
    expect(["audio/mpeg", "audio/wav", "audio/ogg", "audio/flac", "audio/mp4", "audio/aac", "audio/webm"].map((mime) => EXTENSION_BY_MIME[mime])).toEqual(["mp3", "wav", "ogg", "flac", "m4a", "aac", "webm"])
  })

  it("accepts a webm or mp4 container as audio output only for the audio kind", () => {
    expect(acceptsMime("audio", "audio/flac")).toBe(true)
    expect(acceptsMime("audio", "video/webm")).toBe(true)
    expect(acceptsMime("audio", "video/mp4")).toBe(true)
    expect(acceptsMime("audio", "image/png")).toBe(false)
    expect(acceptsMime("video", "audio/mpeg")).toBe(false)
    expect(acceptsMime("image", "video/webm")).toBe(false)
    expect(acceptsMime("audio", null)).toBe(false)
  })
})

describe("probeAudio", () => {
  it("reads the duration and the stream types from ffprobe's JSON", async () => {
    const info = await probeAudio("x", async () => ({ stdout: JSON.stringify({ streams: [{ codec_type: "audio" }, { codec_type: "video" }], format: { duration: "12.3456" } }) }))
    expect(info).toEqual({ durationSec: 12.3, hasAudio: true, hasVideo: true })
  })

  it("tells an audio-only file from a video", async () => {
    expect(await probeAudio("x", async () => ({ stdout: JSON.stringify({ streams: [{ codec_type: "audio" }], format: { duration: "2" } }) }))).toMatchObject({ hasAudio: true, hasVideo: false })
    expect(await probeAudio("x", async () => ({ stdout: JSON.stringify({ streams: [{ codec_type: "video" }], format: { duration: "2" } }) }))).toMatchObject({ hasAudio: false, hasVideo: true })
  })

  it("gives nulls when ffprobe is missing or the output is not JSON", async () => {
    const nulls = { durationSec: null, hasAudio: null, hasVideo: null }
    expect(await probeAudio("x", async () => { throw new Error("ENOENT") })).toEqual(nulls)
    expect(await probeAudio("x", async () => ({ stdout: "nope" }))).toEqual(nulls)
  })
})

const haveFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" })
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
})()
if (!haveFfmpeg) console.warn("[studio media-audio tests] ffmpeg/ffprobe not found: the generated-fixture tests are skipped")

describe.skipIf(!haveFfmpeg)("audio fixtures made by ffmpeg", () => {
  let dir: string
  const specs: Record<string, { file: string; args: string[]; mime: string }> = {
    mp3: { file: "a.mp3", args: ["-c:a", "libmp3lame"], mime: "audio/mpeg" },
    wav: { file: "a.wav", args: ["-c:a", "pcm_s16le"], mime: "audio/wav" },
    ogg: { file: "a.ogg", args: ["-c:a", "libvorbis"], mime: "audio/ogg" },
    flac: { file: "a.flac", args: ["-c:a", "flac"], mime: "audio/flac" },
    m4a: { file: "a.m4a", args: ["-c:a", "aac"], mime: "audio/mp4" },
    webm: { file: "a.webm", args: ["-c:a", "libopus"], mime: "video/webm" },
  }
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "gora-audio-fixtures-"))
    for (const spec of Object.values(specs)) execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", ...spec.args, join(dir, spec.file)])
  })
  afterAll(async () => { await rm(dir, { recursive: true, force: true }) })

  for (const [name, spec] of Object.entries(specs)) {
    it(`sniffs and probes a real ${name}`, async () => {
      const handle = await open(join(dir, spec.file), "r")
      const head = Buffer.alloc(32)
      await handle.read(head, 0, 32, 0)
      await handle.close()
      expect(sniffMime(head)).toBe(spec.mime)
      const info = await probeAudio(join(dir, spec.file))
      expect(info.hasAudio).toBe(true)
      expect(info.hasVideo).toBe(false)
      expect(info.durationSec).toBeGreaterThan(0.8)
    })
  }
})
