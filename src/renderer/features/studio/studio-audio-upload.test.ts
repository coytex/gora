import { describe, expect, it, vi } from "vitest"

vi.mock("../../lib/trpc", () => ({ trpcClient: { studio: {} } }))
vi.mock("../../lib/i18n", () => ({ useT: () => (key: string) => key, useIntlLocale: () => "ru-RU" }))
import { AUDIO_UPLOAD_BYTES_MAX, audioFileProblem, AudioUploadError, uploadStudioAudio, type AudioUploadDeps } from "./studio-audio-upload"
import type { StudioAudioInput } from "../../../shared/studio"

const file = (name: string, type: string, size = 1000) => ({ name, type, size }) as File
const ready: StudioAudioInput = { assetId: "a1", mime: "audio/mpeg", bytes: 1000, durationSec: 30, hasVideo: false }

const deps = (patch: Partial<AudioUploadDeps> = {}): AudioUploadDeps => ({
  uploader: { upload: vi.fn(async (_file, options) => { options.onProgress(0.5); return { assetId: "a1" } }) },
  register: vi.fn(async () => ready),
  ...patch,
})

describe("audioFileProblem", () => {
  it("accepts a recording or a video and refuses anything else, an empty file, and one over the cap", () => {
    expect(audioFileProblem(file("a.mp3", "audio/mpeg"))).toBeNull()
    expect(audioFileProblem(file("a.m4a", ""))).toBeNull()
    expect(audioFileProblem(file("a.mp4", "video/mp4"))).toBeNull()
    expect(audioFileProblem(file("a.png", "image/png"))).toBe("wrong-type")
    expect(audioFileProblem(file("a.mp3", "audio/mpeg", 0))).toBe("wrong-type")
    expect(audioFileProblem(file("a.mp3", "audio/mpeg", AUDIO_UPLOAD_BYTES_MAX + 1))).toBe("too-large")
    expect(audioFileProblem(file("a.mp3", "audio/mpeg", AUDIO_UPLOAD_BYTES_MAX))).toBeNull()
  })
})

describe("uploadStudioAudio", () => {
  it("sends the file, then registers it, reporting each step", async () => {
    const d = deps()
    const phases: string[] = []
    const progress: Array<number | null> = []
    const result = await uploadStudioAudio(file("a.mp3", "audio/mpeg"), d, { signal: new AbortController().signal, onPhase: (phase) => phases.push(phase), onProgress: (fraction) => progress.push(fraction) })
    expect(result).toEqual(ready)
    expect(phases).toEqual(["uploading", "registering"])
    expect(progress).toEqual([0.5])
    expect(d.register).toHaveBeenCalledWith("a1", expect.any(AbortSignal))
  })

  it("sends nothing for a file the owner has to change", async () => {
    const d = deps()
    await expect(uploadStudioAudio(file("a.png", "image/png"), d, { signal: new AbortController().signal })).rejects.toMatchObject({ reason: "wrong-type" })
    await expect(uploadStudioAudio(file("a.mp3", "audio/mpeg", AUDIO_UPLOAD_BYTES_MAX + 1), d, { signal: new AbortController().signal })).rejects.toBeInstanceOf(AudioUploadError)
    expect(d.uploader.upload).not.toHaveBeenCalled()
  })

  it("does not register an upload that was canceled on the way", async () => {
    const abort = new AbortController()
    const d = deps({ uploader: { upload: async () => { abort.abort(); return { assetId: "a1" } } } })
    await expect(uploadStudioAudio(file("a.mp3", "audio/mpeg"), d, { signal: abort.signal })).rejects.toBeInstanceOf(AudioUploadError)
    expect(d.register).not.toHaveBeenCalled()
  })

  it("lets a failure of the upload or the check through as it came", async () => {
    const boom = new Error("boom")
    await expect(uploadStudioAudio(file("a.mp3", "audio/mpeg"), deps({ register: async () => { throw boom } }), { signal: new AbortController().signal })).rejects.toBe(boom)
  })
})
