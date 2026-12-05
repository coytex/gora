/** The service for sound and transcripts: what a model takes, the audio input, the stored params and the cleanup of recordings. */
import { afterEach, describe, expect, it, vi } from "vitest"
import type { StudioGenerateInput, StudioModel } from "../../../../shared/studio"
import { STUDIO_AUDIO_INPUT_KIND, STUDIO_OWNER } from "../../assets/ids"
import { createStudioCatalogs } from "../catalog"
import type { StudioFailure } from "../errors"
import { createStudioService } from "../service"
import { adaptersWith, imageModel, keysWith, musicModel, probeOf, sfxModel, sniffAudio, speechModel, transcriptModel, setup, WAV } from "./harness"

let env: ReturnType<typeof setup>
afterEach(() => env?.cleanup())

function rig(models: StudioModel[], probe = probeOf()) {
  env = setup()
  const adapters = adaptersWith({
    openai: { listModels: (async (_key: string, kind: string) => models.filter((m) => m.kind === kind && m.provider === "openai")) as never },
    openrouter: { listModels: (async (_key: string, kind: string) => models.filter((m) => m.kind === kind && m.provider === "openrouter")) as never },
  })
  const keys = keysWith({ openai: "sk-test-0123456789", openrouter: "sk-or-test-0123456789" })
  const catalogs = createStudioCatalogs({ adapters, keys, now: env.now })
  const jobs = { enqueue: vi.fn(), cancel: vi.fn(async () => {}), start: vi.fn(), stop: vi.fn() }
  const service = createStudioService({ store: env.store, adapters, keys, catalogs, jobs, assets: env.assets, now: env.now, probeAudio: probe, sniffMime: sniffAudio })
  return { service, jobs, probe }
}

const speech = (over: Partial<StudioGenerateInput> = {}): StudioGenerateInput => ({ provider: "openai", model: "tts-test", kind: "audio", prompt: "Hello there", inputAssetIds: [], count: 1, ...over })
const transcript = (assetId: string, over: Partial<StudioGenerateInput> = {}): StudioGenerateInput =>
  ({ provider: "openai", model: "stt-test", kind: "transcript", prompt: "", inputAssetIds: [], count: 1, inputAudioAssetId: assetId, ...over })
const refused = async (promise: Promise<unknown>) => ((await promise.catch((e) => e)) as StudioFailure)
const addRecording = (data: Buffer = WAV, name = "talk.wav") =>
  env.assets.createFromBuffer({ kind: STUDIO_AUDIO_INPUT_KIND, ownerType: STUDIO_OWNER, name, mime: "audio/wav", data })

describe("studio speech, music and sound requests", () => {
  const models = [speechModel(), musicModel({ provider: "openai" }), sfxModel({ provider: "openai" }), imageModel({ provider: "openai", id: "img" })]

  it("stores what was asked, with the model's audio kind", async () => {
    const r = rig(models)
    const { id } = await r.service.generate(speech({ voice: "irina", language: "ru-RU", speed: 1.25, format: "wav" }))
    expect(r.jobs.enqueue).toHaveBeenCalledWith(id)
    expect(r.service.get(id)).toMatchObject({
      kind: "audio", status: "queued", prompt: "Hello there", params: { audioKind: "speech", voice: "irina", language: "ru-RU", speed: 1.25, format: "wav", inputAudioAssetId: null, timestamps: null, inputSeconds: null },
    })
    const music = await r.service.generate(speech({ model: "music-test", prompt: "calm piano", lyrics: "la la", instructions: "slow", duration: 60 }))
    expect(r.service.get(music.id)?.params).toMatchObject({ audioKind: "music", lyrics: "la la", instructions: "slow", duration: 60 })
  })

  it("refuses what a speech model cannot do, with a code the client understands", async () => {
    const r = rig(models)
    const bad = async (over: Partial<StudioGenerateInput>) => (await refused(r.service.generate(speech(over)))).message
    expect(await bad({ voice: "nobody" })).toMatch(/voice nobody/)
    expect(await bad({ speed: 3 })).toMatch(/speed from 0.5 to 2/)
    expect(await bad({ instructions: "whisper" })).toMatch(/style instructions/)
    expect(await bad({ lyrics: "la" })).toMatch(/lyrics/)
    expect(await bad({ instrumental: true })).toMatch(/instrumental/)
    expect(await bad({ language: "de" })).toMatch(/language de/)
    expect(await bad({ format: "flac" })).toMatch(/flac/)
    expect(await bad({ timestamps: "words" })).toMatch(/transcripts/)
    expect(await bad({ inputAudioAssetId: "a1" })).toMatch(/audio file/)
    const long = await refused(r.service.generate(speech({ prompt: "x".repeat(12001) })))
    expect(long.code).toBe("input-too-long")
    expect(r.jobs.enqueue).not.toHaveBeenCalled()
    // «auto» and a regional tag are fine.
    await expect(r.service.generate(speech({ language: "auto" }))).resolves.toHaveProperty("id")
    await expect(r.service.generate(speech({ language: "EN_us", prompt: "other" }))).resolves.toHaveProperty("id")
  })

  it("refuses what music and sound models cannot do", async () => {
    const r = rig(models)
    const bad = async (over: Partial<StudioGenerateInput>) => (await refused(r.service.generate(speech({ model: "music-test", prompt: "x", ...over })))).message
    expect(await bad({ voice: "alloy" })).toMatch(/no voice/)
    expect(await bad({ lyrics: "la", instrumental: true })).toMatch(/cannot go together/)
    expect(await bad({ duration: 121 })).toMatch(/at most 120 s/)
    const sfx = async (over: Partial<StudioGenerateInput>) => (await refused(r.service.generate(speech({ model: "sfx-test", prompt: "boom", ...over })))).message
    expect(await sfx({ duration: 31 })).toMatch(/at most 30 s/)
    expect(await sfx({ lyrics: "x" })).toMatch(/lyrics/)
    await expect(r.service.generate(speech({ model: "sfx-test", prompt: "boom", duration: 30 }))).resolves.toHaveProperty("id")
  })

  it("keeps the sound settings away from image requests", async () => {
    const r = rig(models)
    const error = await refused(r.service.generate({ provider: "openai", model: "img", kind: "image", prompt: "a fox", inputAssetIds: [], count: 1, voice: "alloy" }))
    expect(error.code).toBe("bad-request")
    await expect(r.service.generate({ provider: "openai", model: "img", kind: "image", prompt: "a fox", inputAssetIds: [], count: 1 })).resolves.toHaveProperty("id")
  })

  it("treats a request that differs in any sound setting as a different job, and an identical one as the same", async () => {
    const r = rig(models)
    const first = await r.service.generate(speech({ voice: "alloy" }))
    expect((await r.service.generate(speech({ voice: "alloy" }))).id).toBe(first.id)
    expect((await r.service.generate(speech({ voice: "irina" }))).id).not.toBe(first.id)
    expect((await r.service.generate(speech({ voice: "alloy", speed: 1.5 }))).id).not.toBe(first.id)
    expect((await r.service.generate(speech({ voice: "alloy", language: "en" }))).id).not.toBe(first.id)
    expect((await r.service.generate(speech({ voice: "alloy", format: "wav" }))).id).not.toBe(first.id)
    expect(r.jobs.enqueue).toHaveBeenCalledTimes(5)
  })
})

describe("studio audio input", () => {
  it("accepts a recording, answers its type, size and length, and caches the probe", async () => {
    const r = rig([transcriptModel()])
    const rec = await addRecording()
    await expect(r.service.addAudioInput(rec.id)).resolves.toEqual({ assetId: rec.id, mime: "audio/wav", bytes: WAV.length, durationSec: 90, hasVideo: false })
    await r.service.addAudioInput(rec.id)
    expect(r.probe).toHaveBeenCalledTimes(1)
  })

  it("trusts the bytes: a file that is not audio is refused and deleted", async () => {
    const r = rig([transcriptModel()])
    const fake = await addRecording(Buffer.from("not audio at all, a text file ".repeat(4)), "talk.wav")
    expect((await refused(r.service.addAudioInput(fake.id))).code).toBe("unsupported-media")
    expect(env.assets.get(fake.id)?.deletedAt).not.toBeNull()
    const picture = await addRecording(Buffer.from([0xff, 0xd8, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0]), "p.mp3")
    expect((await refused(r.service.addAudioInput(picture.id))).code).toBe("unsupported-media")
  })

  it("refuses a file with no sound or no readable length, and one that is too long", async () => {
    const mute = rig([transcriptModel()], probeOf({ hasAudio: false }))
    expect((await refused(mute.service.addAudioInput((await addRecording()).id))).code).toBe("unsupported-media")
    env.cleanup()
    const unknown = rig([transcriptModel()], probeOf({ durationSec: null }))
    expect((await refused(unknown.service.addAudioInput((await addRecording()).id))).code).toBe("unsupported-media")
    env.cleanup()
    const broken = rig([transcriptModel()])
    broken.probe.mockRejectedValueOnce(new Error("ffprobe: invalid data"))
    expect((await refused(broken.service.addAudioInput((await addRecording()).id))).code).toBe("unsupported-media")
    env.cleanup()
    const long = rig([transcriptModel()], probeOf({ durationSec: 4 * 3600 + 1 }))
    const rec = await addRecording()
    expect((await refused(long.service.addAudioInput(rec.id))).code).toBe("input-too-long")
    expect(env.assets.get(rec.id)?.deletedAt).not.toBeNull()
  })

  it("takes only assets that were uploaded for a transcript", async () => {
    const r = rig([transcriptModel()])
    const other = await env.assets.createFromBuffer({ kind: "chat-image", ownerType: "sub-chat", ownerId: "s1", name: "a.wav", mime: "audio/wav", data: WAV })
    const elsewhere = await env.assets.createFromBuffer({ kind: STUDIO_AUDIO_INPUT_KIND, ownerType: "diary-entry", ownerId: "d1", name: "a.wav", mime: "audio/wav", data: WAV })
    for (const id of [other.id, elsewhere.id, "nosuchasset0000"]) expect((await refused(r.service.addAudioInput(id))).code, id).toBe("bad-request")
    // A wrongly named upload that is someone else's is never deleted by a refusal.
    expect(env.assets.get(other.id)?.deletedAt).toBeNull()
  })

  it("says so when ffprobe is not available", async () => {
    env = setup()
    const keys = keysWith()
    const adapters = adaptersWith()
    const service = createStudioService({ store: env.store, adapters, keys, catalogs: createStudioCatalogs({ adapters, keys }), jobs: { enqueue: vi.fn(), cancel: vi.fn(), start: vi.fn(), stop: vi.fn() }, assets: env.assets, sniffMime: sniffAudio })
    expect((await refused(service.addAudioInput((await addRecording()).id))).code).toBe("internal")
  })
})

describe("studio transcript requests", () => {
  it("stores the recording, its length and a segments default, then queues", async () => {
    const r = rig([transcriptModel({ timestamps: ["segments", "words"], diarize: true, languages: ["ru", "en"] })])
    const rec = await addRecording()
    const { id } = await r.service.generate(transcript(rec.id, { language: "ru", prompt: "names: Ivan" }))
    expect(r.service.get(id)).toMatchObject({
      kind: "transcript", prompt: "names: Ivan", params: { inputAudioAssetId: rec.id, inputSeconds: 90, timestamps: "segments", diarize: false, language: "ru", audioKind: null },
    })
    const words = await r.service.generate(transcript(rec.id, { timestamps: "words", diarize: true }))
    expect(r.service.get(words.id)?.params).toMatchObject({ timestamps: "words", diarize: true })
    expect(r.jobs.enqueue).toHaveBeenCalledTimes(2)
  })

  it("keeps plain text when the model gives no timestamps", async () => {
    const r = rig([transcriptModel({ timestamps: [] })])
    const { id } = await r.service.generate(transcript((await addRecording()).id))
    expect(r.service.get(id)?.params.timestamps).toBe("none")
  })

  it("refuses timestamps, speakers and languages the model lacks, and a missing or foreign file", async () => {
    const r = rig([transcriptModel({ languages: ["ru"] })])
    const rec = await addRecording()
    const bad = async (over: Partial<StudioGenerateInput>) => (await refused(r.service.generate(transcript(rec.id, over)))).message
    expect(await bad({ timestamps: "words" })).toMatch(/words timestamps/)
    expect(await bad({ diarize: true })).toMatch(/speakers/)
    expect(await bad({ language: "en" })).toMatch(/language en/)
    expect(await bad({ voice: "alloy" })).toMatch(/do not apply/)
    expect(await bad({ inputAudioAssetId: undefined })).toMatch(/needs an audio file/)
    expect((await refused(r.service.generate(transcript("nosuchasset0000")))).code).toBe("bad-request")
    expect(r.jobs.enqueue).not.toHaveBeenCalled()
  })

  it("refuses a recording over the length limit even when it was probed earlier", async () => {
    const r = rig([transcriptModel()], probeOf({ durationSec: 5 * 3600 }))
    const rec = await addRecording()
    expect((await refused(r.service.generate(transcript(rec.id)))).code).toBe("input-too-long")
  })

  it("does not queue a second job for the same recording and settings", async () => {
    const r = rig([transcriptModel()])
    const rec = await addRecording()
    const first = await r.service.generate(transcript(rec.id))
    expect((await r.service.generate(transcript(rec.id))).id).toBe(first.id)
    expect((await r.service.generate(transcript(rec.id, { language: "ru" }))).id).not.toBe(first.id)
  })

  it("deletes the recording with the last transcript that reads it", async () => {
    const r = rig([transcriptModel()])
    const rec = await addRecording()
    const a = (await r.service.generate(transcript(rec.id))).id
    const b = (await r.service.generate(transcript(rec.id, { language: "ru" }))).id
    await r.service.remove(a)
    expect(env.assets.get(rec.id)?.deletedAt).toBeNull()
    await r.service.remove(b)
    expect(env.assets.get(rec.id)?.deletedAt).not.toBeNull()
  })
})
