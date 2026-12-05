import { mkdir, readdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { STUDIO_LIMITS, withStudioParamsDefaults, type StudioTranscript } from "../../../../shared/studio"
import { STUDIO_AUDIO_INPUT_KIND, STUDIO_AUDIO_KIND, STUDIO_OWNER } from "../../assets/ids"
import type { MediaRunner } from "../../media-process/ffmpeg"
import type { StudioInputAudio, StudioPollResult, StudioRequest, StudioSubmitResult } from "../adapters/types"
import { jobTimeoutMs, JOB_TIMEOUT_MS } from "../jobs"
import { StudioFailure } from "../errors"
import { PNG } from "./harness"
import { localModel, MP3, musicModel, rigWith, sfxModel, speechModel, transcriptModel, type Rig, WAV, WEBM } from "./jobs-pipeline-rig"

let rig: Rig | undefined
afterEach(() => rig?.env.cleanup())

const audio = (params: Partial<ReturnType<typeof withStudioParamsDefaults>> = {}) => ({ aspectRatio: null, resolution: null, duration: null, count: 1, audio: null, seed: null, ...params })
const done = (...files: Buffer[]): StudioSubmitResult => ({ state: "done", files: files.map((bytes) => ({ kind: "bytes" as const, bytes })) })

describe("studio jobs: audio output", () => {
  it("stores speech as a studio-audio asset with its mime, duration and a character-based estimate", async () => {
    rig = rigWith({ models: [speechModel()], adapters: { openai: { submit: async () => done(MP3) } } })
    const id = rig.run({ prompt: "x".repeat(2000), params: audio({ audioKind: "speech", voice: "alloy" }) })
    await rig.finished(id)
    const g = rig.row(id)
    expect(g).toMatchObject({ status: "done", error: null, progress: 1, costEstimated: true })
    expect(g.costUsd).toBeCloseTo(0.03, 6)
    expect(g.outputs).toHaveLength(1)
    expect(g.outputs[0]).toMatchObject({ mime: "audio/mpeg", bytes: MP3.length, width: null, height: null, durationSec: 3.5 })
    const asset = rig.env.assets.get(g.outputs[0]!.assetId)!
    expect(asset).toMatchObject({ kind: STUDIO_AUDIO_KIND, ownerType: STUDIO_OWNER, ownerId: id, mime: "audio/mpeg" })
    expect(asset.name).toMatch(/\.mp3$/)
    const request = rig.spies.openai!.submit.mock.calls[0]![2] as StudioRequest
    expect(request).toMatchObject({ kind: "audio", audioKind: "speech", voice: "alloy", prompt: "x".repeat(2000), timeoutMs: JOB_TIMEOUT_MS.audio })
  })

  it("makes one piece of music however many files the provider sends, and as many sounds as were asked for", async () => {
    rig = rigWith({ models: [musicModel(), sfxModel()], adapters: { openai: { submit: async () => done(MP3, MP3, MP3) } } })
    const music = rig.run({ model: "music-1", params: audio({ audioKind: "music", count: 3, duration: 20 }) })
    await rig.finished(music)
    expect(rig.row(music).outputs).toHaveLength(1)
    expect(rig.row(music).costUsd).toBeCloseTo(0.2, 6)
    const sfx = rig.run({ model: "sfx-1", params: audio({ audioKind: "sfx", count: 2 }) })
    await rig.finished(sfx)
    expect(rig.row(sfx).outputs).toHaveLength(2)
    expect(rig.row(sfx).costUsd).toBeCloseTo(0.05, 6)
  })

  it("stores wav, and calls a webm that has no picture audio but refuses one that has", async () => {
    rig = rigWith({ models: [speechModel()], adapters: { openai: { submit: async () => done(WAV) } } })
    const wav = rig.run({ params: audio({ audioKind: "speech" }) })
    await rig.finished(wav)
    expect(rig.row(wav).outputs[0]).toMatchObject({ mime: "audio/wav" })
    expect(rig.env.assets.get(rig.row(wav).outputs[0]!.assetId)!.name).toMatch(/\.wav$/)
    rig.env.cleanup()

    rig = rigWith({ models: [speechModel()], adapters: { openai: { submit: async () => done(WEBM) } } })
    const webm = rig.run({ params: audio({ audioKind: "speech" }) })
    await rig.finished(webm)
    expect(rig.row(webm).outputs[0]).toMatchObject({ mime: "audio/webm" })
    rig.env.cleanup()

    rig = rigWith({ models: [speechModel()], adapters: { openai: { submit: async () => done(WEBM) } }, deps: { probeAudio: async () => ({ durationSec: 2, hasAudio: true, hasVideo: true }) } })
    const video = rig.run({ params: audio({ audioKind: "speech" }) })
    await rig.finished(video)
    expect(rig.row(video)).toMatchObject({ status: "failed", error: { code: "download-failed" } })
  })

  it("refuses an output that is not audio, and an audio file the probe says has no audio stream", async () => {
    rig = rigWith({ models: [speechModel()], adapters: { openai: { submit: async () => done(PNG) } } })
    const png = rig.run({ params: audio({ audioKind: "speech" }) })
    await rig.finished(png)
    expect(rig.row(png)).toMatchObject({ status: "failed", error: { code: "download-failed" } })
    rig.env.cleanup()

    rig = rigWith({ models: [speechModel()], adapters: { openai: { submit: async () => done(MP3) } }, deps: { probeAudio: async () => ({ durationSec: null, hasAudio: false, hasVideo: false }) } })
    const empty = rig.run({ params: audio({ audioKind: "speech" }) })
    await rig.finished(empty)
    expect(rig.row(empty)).toMatchObject({ status: "failed", error: { code: "download-failed" } })
  })

  it("still stores audio when ffprobe is missing (the duration stays unknown)", async () => {
    rig = rigWith({ models: [speechModel()], adapters: { openai: { submit: async () => done(MP3) } }, deps: { probeAudio: async () => ({ durationSec: null, hasAudio: null, hasVideo: null }) } })
    const id = rig.run({ params: audio({ audioKind: "speech" }) })
    await rig.finished(id)
    expect(rig.row(id)).toMatchObject({ status: "done" })
    expect(rig.row(id).outputs[0]!.durationSec).toBeNull()
  })

  it("moves a staged file from a local engine into the asset store and removes the staged copy", async () => {
    let staged = ""
    rig = rigWith({
      models: [localModel({ id: "speaches/piper", kind: "audio", audioKind: "speech" }, "light", "speaches")],
      adapters: {
        "local-server": {
          submit: async () => {
            const { staging } = rig!.env.assets.roots()
            await mkdir(staging, { recursive: true })
            staged = join(staging, "engine-out.mp3")
            await writeFile(staged, MP3)
            return { state: "done", files: [{ kind: "file", path: staged, mime: "audio/mpeg" }] }
          },
        },
      },
    })
    const id = rig.run({ params: audio({ audioKind: "speech" }) })
    await rig.finished(id)
    expect(rig.row(id)).toMatchObject({ status: "done", costUsd: null, costEstimated: false })
    expect(rig.env.assets.resolveFile(rig.row(id).outputs[0]!.assetId)).not.toBeNull()
    await expect(readdir(join(rig.env.assets.roots().staging, "engine-out.mp3"))).rejects.toThrow()
    expect((await readdir(rig.env.assets.roots().staging)).filter((name) => name.endsWith("engine-out.mp3"))).toEqual([])
    expect(staged).not.toBe("")
  })

  it("leaves a file outside staging where it is, and fails on a missing staged file", async () => {
    rig = rigWith({
      models: [localModel({ id: "speaches/piper", kind: "audio", audioKind: "speech" }, "light", "speaches")],
      adapters: { "local-server": { submit: async () => ({ state: "done", files: [{ kind: "file", path: join(rig!.env.dir, "elsewhere.mp3"), mime: null }] }) } },
    })
    await writeFile(join(rig.env.dir, "elsewhere.mp3"), MP3)
    const id = rig.run({ params: audio({ audioKind: "speech" }) })
    await rig.finished(id)
    expect(rig.row(id).status).toBe("done")
    expect((await readdir(rig.env.dir)).includes("elsewhere.mp3")).toBe(true)
    rig.env.cleanup()

    rig = rigWith({
      models: [localModel({ id: "speaches/piper", kind: "audio", audioKind: "speech" }, "light", "speaches")],
      adapters: { "local-server": { submit: async () => ({ state: "done", files: [{ kind: "file", path: "/nonexistent/out.mp3", mime: null }] }) } },
    })
    const missing = rig.run({ params: audio({ audioKind: "speech" }) })
    await rig.finished(missing)
    expect(rig.row(missing)).toMatchObject({ status: "failed", error: { code: "download-failed" } })
  })

  it("stores audio the provider gave as a URL, through the download guard with the audio kind", async () => {
    const download = vi.fn(async (_url: string, options: { destPath: string }) => {
      await writeFile(options.destPath, MP3)
      return { bytes: MP3.length, mime: "audio/mpeg" }
    })
    rig = rigWith({ models: [speechModel()], adapters: { openai: { submit: async () => ({ state: "done", files: [{ kind: "url", url: "https://cdn.example.com/a.mp3" }] }) } }, deps: { download } })
    const id = rig.run({ params: audio({ audioKind: "speech" }) })
    await rig.finished(id)
    expect(download.mock.calls[0]![1]).toMatchObject({ kind: "audio" })
    expect(rig.row(id).outputs[0]).toMatchObject({ mime: "audio/mpeg" })
  })
})

describe("studio job timeouts", () => {
  it("is the kind's default for a cloud model", () => {
    expect(jobTimeoutMs("audio", speechModel(), { count: 1 })).toBe(JOB_TIMEOUT_MS.audio)
    expect(jobTimeoutMs("transcript", transcriptModel(), { audioSeconds: 60 })).toBe(JOB_TIMEOUT_MS.transcript)
    expect(jobTimeoutMs("image", null)).toBe(JOB_TIMEOUT_MS.image)
  })

  it("grows to 4 times a slow local model's expected time per item", () => {
    const slow = localModel({ local: { engine: "sdcpp", target: "server", lane: "heavy", expectedSeconds: 600, realTimeFactor: null, license: null, commercialOk: null, measured: true } })
    expect(jobTimeoutMs("image", slow, { count: 1 })).toBe(4 * 600 * 1000)
    expect(jobTimeoutMs("image", slow, { count: 2 })).toBe(4 * 600 * 2 * 1000)
    const quick = localModel({ local: { engine: "sdcpp", target: "server", lane: "heavy", expectedSeconds: 30, realTimeFactor: null, license: null, commercialOk: null, measured: true } })
    expect(jobTimeoutMs("image", quick, { count: 1 })).toBe(JOB_TIMEOUT_MS.image)
  })

  it("follows the audio's length for a transcript: the real-time factor with slack, else the audio's own length", () => {
    const slowStt = transcriptModel({ local: { engine: "e", target: "server", lane: "attach", expectedSeconds: null, realTimeFactor: 0.5, license: null, commercialOk: null, measured: true } })
    // 3 hours of audio at half real time: 3 x slack x 3 h.
    expect(jobTimeoutMs("transcript", slowStt, { audioSeconds: 10_800 })).toBe(10_800 * 6 * 1000)
    expect(jobTimeoutMs("transcript", transcriptModel(), { audioSeconds: 7200 })).toBe(7200 * 1000)
    // 4 x expected time per minute of audio.
    const perMinute = transcriptModel({ local: { engine: "e", target: "server", lane: "attach", expectedSeconds: 60, realTimeFactor: 5, license: null, commercialOk: null, measured: true } })
    expect(jobTimeoutMs("transcript", perMinute, { audioSeconds: 6000 })).toBe(Math.max(JOB_TIMEOUT_MS.transcript, 4 * 60 * 100 * 1000, 6000 * 0.6 * 1000))
  })

  it("is given to the adapter as the request's timeout", async () => {
    const slow = localModel({ local: { engine: "sdcpp", target: "server", lane: "heavy", expectedSeconds: 600, realTimeFactor: null, license: null, commercialOk: null, measured: true } })
    rig = rigWith({ models: [slow], adapters: { "local-server": { submit: async () => done(PNG) } } })
    const id = rig.run()
    await rig.finished(id)
    expect((rig.spies["local-server"]!.submit.mock.calls[0]![2] as StudioRequest).timeoutMs).toBe(2_400_000)
  })
})

/** A fake ffmpeg for the audio-prep and joining steps: it writes the output file it is given. */
const fakeFfmpeg = (silenceLog = ""): { runner: MediaRunner; calls: string[][] } => {
  const calls: string[][] = []
  return {
    calls,
    runner: async (_binary, args) => {
      calls.push(args)
      if (args.includes("null")) return { stdout: "", stderr: silenceLog }
      await writeFile(args[args.length - 1]!, MP3)
      return { stdout: "", stderr: "" }
    },
  }
}

const transcriptOf = (text: string, start: number, end: number, extra: Partial<StudioTranscript> = {}): StudioTranscript => ({
  language: "ru", durationSec: end, text, segments: [{ start, end, text, speaker: null }], words: null, truncated: false, ...extra,
})

async function withInput(r: Rig, bytes: Buffer = WAV): Promise<string> {
  const asset = await r.env.assets.createFromBuffer({ kind: STUDIO_AUDIO_INPUT_KIND, ownerType: STUDIO_OWNER, name: "talk.wav", mime: "audio/wav", data: bytes })
  return asset.id
}

describe("studio jobs: transcripts", () => {
  it("finishes a transcript with no outputs, the transcript on the row and a per-minute cost", async () => {
    const ffmpeg = fakeFfmpeg()
    let seen: StudioInputAudio | null = null
    rig = rigWith({
      models: [transcriptModel()],
      adapters: { openai: { submit: async (_k, _m, _r, inputs) => { seen = inputs.audio; return { state: "done", files: [], transcript: transcriptOf("привет мир", 0, 90) } } } },
      deps: { mediaRunner: ffmpeg.runner, probeAudio: async () => ({ durationSec: 90, hasAudio: true, hasVideo: false }) },
    })
    const inputId = await withInput(rig)
    const id = rig.run({ kind: "transcript", prompt: "", params: audio({ inputAudioAssetId: inputId, inputSeconds: 90, timestamps: "segments" }) })
    await rig.finished(id)
    const g = rig.row(id)
    expect(g).toMatchObject({ status: "done", error: null, progress: 1, outputs: [], costEstimated: true })
    expect(g.costUsd).toBeCloseTo(0.009, 6)
    expect(g.transcript).toMatchObject({ text: "привет мир", language: "ru" })
    expect(seen).toMatchObject({ mime: "audio/wav", offsetSec: 0, durationSec: 90 })
    expect((rig.spies.openai!.submit.mock.calls[0]![2] as StudioRequest)).toMatchObject({ kind: "transcript", timestamps: "segments", diarize: false })
    // The work folder is gone.
    expect((await readdir(rig.env.assets.roots().staging)).filter((name) => name.startsWith("studio-"))).toEqual([])
  })

  it("splits a long input, submits the pieces in order with their offsets and merges the transcripts", async () => {
    const ffmpeg = fakeFfmpeg("silence_start: 570\nsilence_end: 572 | silence_duration: 2\nsilence_start: 1150\nsilence_end: 1152 | silence_duration: 2")
    const offsets: number[] = []
    rig = rigWith({
      models: [transcriptModel({ maxInputSeconds: 600 })],
      adapters: {
        openai: {
          // Like the real adapters: times come back already shifted by the piece's offset.
          submit: async (_k, _m, _r, inputs) => {
            const offset = inputs.audio!.offsetSec
            offsets.push(offset)
            return { state: "done", files: [], transcript: transcriptOf(`часть ${offsets.length}`, offset + 1, offset + 5) }
          },
        },
      },
      deps: { mediaRunner: ffmpeg.runner, probeAudio: async () => ({ durationSec: 1500, hasAudio: true, hasVideo: false }) },
    })
    const inputId = await withInput(rig)
    const id = rig.run({ kind: "transcript", prompt: "", params: audio({ inputAudioAssetId: inputId, inputSeconds: 1500 }) })
    await rig.finished(id)
    expect(offsets).toEqual([0, 571, 1151])
    const g = rig.row(id)
    expect(g.status).toBe("done")
    expect(g.transcript!.text).toBe("часть 1 часть 2 часть 3")
    expect(g.transcript!.durationSec).toBe(1500)
    const starts = g.transcript!.segments.map((segment) => segment.start)
    expect(starts).toEqual([1, 572, 1152])
    expect(starts).toEqual([...starts].sort((a, b) => a - b))
    expect(g.costUsd).toBeCloseTo(0.15, 6)
  })

  it("shows progress i/n while the pieces run", async () => {
    const ffmpeg = fakeFfmpeg()
    const seen: (number | null)[] = []
    rig = rigWith({
      models: [transcriptModel({ maxInputSeconds: 600 })],
      adapters: { openai: { submit: async (_k, _m, _r, inputs) => { seen.push(rig!.row(id).progress); return { state: "done", files: [], transcript: transcriptOf("x", inputs.audio!.offsetSec, inputs.audio!.offsetSec + 1) } } } },
      deps: { mediaRunner: ffmpeg.runner, probeAudio: async () => ({ durationSec: 1500, hasAudio: true, hasVideo: false }) },
    })
    const inputId = await withInput(rig)
    const id = rig.run({ kind: "transcript", prompt: "", params: audio({ inputAudioAssetId: inputId, inputSeconds: 1500 }) })
    await rig.finished(id)
    expect(seen).toEqual([0, 1 / 3, 2 / 3])
  })

  it("fails the job when a later piece fails, and cleans up the work folder", async () => {
    const ffmpeg = fakeFfmpeg()
    let calls = 0
    rig = rigWith({
      models: [transcriptModel({ maxInputSeconds: 600 })],
      adapters: { openai: { submit: async (_k, _m, _r, inputs) => { calls += 1; if (calls === 2) throw new StudioFailure("provider-error", "boom"); return { state: "done", files: [], transcript: transcriptOf("x", 0, 1) } } } },
      deps: { mediaRunner: ffmpeg.runner, probeAudio: async () => ({ durationSec: 1500, hasAudio: true, hasVideo: false }) },
    })
    const inputId = await withInput(rig)
    const id = rig.run({ kind: "transcript", prompt: "", params: audio({ inputAudioAssetId: inputId, inputSeconds: 1500 }) })
    await rig.finished(id)
    expect(rig.row(id)).toMatchObject({ status: "failed", error: { code: "provider-error" } })
    expect(calls).toBe(2)
    expect((await readdir(rig.env.assets.roots().staging)).filter((name) => name.startsWith("studio-"))).toEqual([])
  })

  it("keeps a stored transcript within the 5 MB cap: words go first, then the text is cut", async () => {
    const ffmpeg = fakeFfmpeg()
    const huge: StudioTranscript = {
      language: "en", durationSec: 60, text: "w ".repeat(2_000_000),
      segments: [{ start: 0, end: 60, text: "w ".repeat(2_000_000), speaker: null }], words: [{ start: 0, end: 1, word: "w" }], truncated: false,
    }
    rig = rigWith({
      models: [transcriptModel()], adapters: { openai: { submit: async () => ({ state: "done", files: [], transcript: huge }) } },
      deps: { mediaRunner: ffmpeg.runner, probeAudio: async () => ({ durationSec: 60, hasAudio: true, hasVideo: false }) },
    })
    const inputId = await withInput(rig)
    const id = rig.run({ kind: "transcript", prompt: "", params: audio({ inputAudioAssetId: inputId, inputSeconds: 60 }) })
    await rig.finished(id)
    const t = rig.row(id).transcript!
    expect(rig.row(id).status).toBe("done")
    expect(t.truncated).toBe(true)
    expect(t.words).toBeNull()
    expect(Buffer.byteLength(JSON.stringify(t))).toBeLessThanOrEqual(STUDIO_LIMITS.transcriptJsonBytesMax)
  })

  it("fails when the provider returns no transcript, when the audio is gone, and when the file has no sound", async () => {
    const ffmpeg = fakeFfmpeg()
    rig = rigWith({
      models: [transcriptModel()], adapters: { openai: { submit: async () => ({ state: "done", files: [] }) } },
      deps: { mediaRunner: ffmpeg.runner, probeAudio: async () => ({ durationSec: 60, hasAudio: true, hasVideo: false }) },
    })
    const inputId = await withInput(rig)
    const empty = rig.run({ kind: "transcript", prompt: "", params: audio({ inputAudioAssetId: inputId, inputSeconds: 60 }) })
    await rig.finished(empty)
    expect(rig.row(empty)).toMatchObject({ status: "failed", error: { code: "provider-error" } })
    const gone = rig.run({ kind: "transcript", prompt: "", params: audio({ inputAudioAssetId: "missing0000000000", inputSeconds: 60 }) })
    await rig.finished(gone)
    expect(rig.row(gone)).toMatchObject({ status: "failed", error: { code: "bad-request" } })
    rig.env.cleanup()

    rig = rigWith({
      models: [transcriptModel()], adapters: { openai: { submit: async () => ({ state: "done", files: [], transcript: transcriptOf("x", 0, 1) }) } },
      deps: { mediaRunner: ffmpeg.runner, probeAudio: async () => ({ durationSec: 60, hasAudio: false, hasVideo: true }) },
    })
    const videoOnly = rig.run({ kind: "transcript", prompt: "", params: audio({ inputAudioAssetId: await withInput(rig), inputSeconds: 60 }) })
    await rig.finished(videoOnly)
    expect(rig.row(videoOnly)).toMatchObject({ status: "failed", error: { code: "unsupported-media" } })
    expect(rig.spies.openai!.submit).not.toHaveBeenCalled()
  })

  it("resumes a transcript that was pending at the provider, without preparing the audio again", async () => {
    rig = rigWith({
      models: [transcriptModel()],
      adapters: { openai: { poll: async () => ({ state: "done", files: [], transcript: transcriptOf("готово", 0, 30) }) } },
    })
    const row = (await import("./harness")).newRow({ kind: "transcript", provider: "openai", model: "whisper-1", prompt: "", params: audio({ inputSeconds: 30 }) })
    rig.env.store.insert(row)
    rig.env.store.update(row.id, { status: "running", startedAt: rig.env.now(), ref: { id: "t-1" } })
    rig.jobs.start()
    await rig.finished(row.id)
    expect(rig.row(row.id)).toMatchObject({ status: "done" })
    expect(rig.row(row.id).transcript!.text).toBe("готово")
    expect(rig.spies.openai!.submit).not.toHaveBeenCalled()
  })
})

describe("studio jobs: long speech", () => {
  it("speaks a text longer than the model takes in pieces, in order, and stores one joined file", async () => {
    const ffmpeg = fakeFfmpeg()
    const prompts: string[] = []
    rig = rigWith({
      models: [speechModel({ textMax: 50 })],
      adapters: { openai: { submit: async (_k, _m, request) => { prompts.push(request.prompt); return done(MP3) } } },
      deps: { mediaRunner: ffmpeg.runner },
    })
    const text = "Первое предложение здесь. Второе предложение там. Третье предложение тоже. Четвёртое и последнее."
    const id = rig.run({ prompt: text, params: audio({ audioKind: "speech", format: "mp3" }) })
    await rig.finished(id)
    const g = rig.row(id)
    expect(g.status).toBe("done")
    expect(prompts.length).toBeGreaterThanOrEqual(2)
    expect(prompts.every((prompt) => prompt.length <= 50)).toBe(true)
    expect(prompts.join(" ").split(/\s+/)).toEqual(text.split(/\s+/))
    expect(g.outputs).toHaveLength(1)
    expect(g.outputs[0]).toMatchObject({ mime: "audio/mpeg" })
    // One join call, over every piece; the estimate counts the whole text.
    const joins = ffmpeg.calls.filter((args) => args.includes("concat"))
    expect(joins).toHaveLength(1)
    expect(g.costUsd).toBeCloseTo((0.015 * text.length) / 1000, 8)
    expect((await readdir(rig.env.assets.roots().staging)).filter((name) => name.startsWith("studio-"))).toEqual([])
  })

  it("gives every piece of a long speech its own deadline, not one shared by the whole job", async () => {
    const ffmpeg = fakeFfmpeg()
    const polls = new Map<string, number>()
    let submits = 0
    rig = rigWith({
      models: [speechModel({ textMax: 50 })],
      adapters: {
        openai: {
          submit: async () => ({ state: "pending", ref: { id: `p-${++submits}` } }),
          // Each piece takes 15 min (the default limit is 20): together they pass any single piece's limit.
          poll: async (_k, ref): Promise<StudioPollResult> => {
            const n = (polls.get(ref.id) ?? 0) + 1
            polls.set(ref.id, n)
            if (n === 1) { rig!.env.advance(15 * 60_000); return { state: "running", progress: null } }
            return { state: "done", files: [{ kind: "bytes", bytes: MP3 }] }
          },
        },
      },
      deps: { mediaRunner: ffmpeg.runner },
    })
    const text = "Первое предложение здесь. Второе предложение там. Третье предложение тоже. Четвёртое и последнее."
    const id = rig.run({ prompt: text, params: audio({ audioKind: "speech", format: "mp3" }) })
    await rig.finished(id)
    expect(submits).toBeGreaterThanOrEqual(2)
    expect(rig.row(id).status).toBe("done")
    expect(rig.spies.openai!.cancel).not.toHaveBeenCalled()
  })

  it("sends a text that fits as one request, with no join", async () => {
    const ffmpeg = fakeFfmpeg()
    rig = rigWith({ models: [speechModel({ textMax: 500 })], adapters: { openai: { submit: async () => done(MP3) } }, deps: { mediaRunner: ffmpeg.runner } })
    const id = rig.run({ prompt: "Коротко.", params: audio({ audioKind: "speech" }) })
    await rig.finished(id)
    expect(rig.spies.openai!.submit).toHaveBeenCalledTimes(1)
    expect(ffmpeg.calls).toEqual([])
  })

  it("fails the job, and cleans up, when a piece fails", async () => {
    const ffmpeg = fakeFfmpeg()
    let calls = 0
    rig = rigWith({
      models: [speechModel({ textMax: 30 })],
      adapters: { openai: { submit: async () => { calls += 1; if (calls === 2) throw new StudioFailure("rate-limited", "slow"); return done(MP3) } } },
      deps: { mediaRunner: ffmpeg.runner },
    })
    const id = rig.run({ prompt: "Первое предложение. Второе предложение. Третье предложение.", params: audio({ audioKind: "speech" }) })
    await rig.finished(id)
    expect(rig.row(id)).toMatchObject({ status: "failed", error: { code: "rate-limited" } })
    expect(ffmpeg.calls).toEqual([])
    expect((await readdir(rig.env.assets.roots().staging)).filter((name) => name.startsWith("studio-"))).toEqual([])
  })
})

describe("studio jobs: cloud audio requests with a pending job", () => {
  it("polls a music job until it is done and stores it", async () => {
    const poll = vi.fn(async (): Promise<StudioPollResult> => ({ state: "done", files: [{ kind: "bytes", bytes: MP3 }] }))
    rig = rigWith({ models: [musicModel()], adapters: { openai: { submit: async () => ({ state: "pending", ref: { id: "m-1" } }), poll } } })
    const id = rig.run({ model: "music-1", params: audio({ audioKind: "music", duration: 30 }) })
    await rig.finished(id)
    expect(rig.row(id)).toMatchObject({ status: "done", progress: 1 })
    expect(rig.row(id).outputs[0]).toMatchObject({ mime: "audio/mpeg" })
    expect(rig.sleeps[0]).toBe(3000)
  })
})
