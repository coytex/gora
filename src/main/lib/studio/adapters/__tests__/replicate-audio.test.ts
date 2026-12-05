import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { classifyReplicateAudio, createReplicateAdapter } from "../replicate"
import { KEY, mockFetch } from "./fetch-mock"
import { inputs, NEVER_ABORTED, req } from "./request-fixtures"

const model = (owner: string, name: string, input: Record<string, unknown> | null, extra: Record<string, unknown> = {}) => ({
  owner, name, description: `${name} model`, is_official: false,
  latest_version: { id: `${name}-v1`, ...(input ? { openapi_schema: { components: { schemas: { Input: input } } } } : {}) },
  ...extra,
})

const kokoro = model("jaaari", "kokoro-82m", { properties: { text: { type: "string" }, voice: { type: "string", enum: ["af_nicole", "bf_emma"] }, speed: { type: "number", minimum: 0.5, maximum: 2 } }, required: ["text"] })
const xtts = model("lucataco", "xtts-v2", { properties: { text: { type: "string" }, speaker: { type: "string", format: "uri" }, language: { type: "string", enum: ["en", "ru"] } }, required: ["text", "speaker"] })
const musicgen = model("meta", "musicgen", { properties: { prompt: { type: "string" }, duration: { type: "integer", minimum: 1, maximum: 30 }, output_format: { type: "string", enum: ["wav", "mp3"] } }, required: ["prompt"] }, { is_official: true })
const audiogen = model("sepal", "audiogen", { properties: { prompt: { type: "string" }, duration: { type: "integer", maximum: 10 } }, required: ["prompt"] }, { description: "Generate sound effects from text" })
const noSchema = model("x", "mystery", null)
const whisper = model("openai", "whisper", { properties: { audio: { type: "string", format: "uri" }, language: { type: "string", enum: ["auto", "en", "ru"] }, initial_prompt: { type: "string" } }, required: ["audio"] }, { is_official: true })

function fetchFor() {
  return mockFetch(({ url }) => {
    if (url.endsWith("/collections/text-to-speech")) return { json: { models: [kokoro, xtts, noSchema] } }
    if (url.endsWith("/collections/ai-music-generation")) return { json: { models: [musicgen, audiogen] } }
    if (url.endsWith("/collections/speech-to-text")) return { json: { models: [whisper] } }
    if (url.endsWith("/predictions") || url.includes("/predictions")) return { json: { id: "p1" } }
    if (url.endsWith("/files")) return { json: { urls: { get: "https://api.replicate.com/v1/files/f1" } } }
    return { status: 404, json: {} }
  })
}

describe("replicate audio catalog", () => {
  it("lists speech, music and sfx models from the collections, dropping what it cannot drive", async () => {
    const { fetch } = fetchFor()
    const models = await createReplicateAdapter({ fetch }).listModels(KEY, "audio")
    expect(models.map((m) => [m.id, m.audioKind])).toEqual([["jaaari/kokoro-82m", "speech"], ["meta/musicgen", "music"], ["sepal/audiogen", "sfx"]])
    expect(models[0]).toMatchObject({ kind: "audio", provider: "replicate", voices: [{ id: "af_nicole" }, { id: "bf_emma" }], speed: { min: 0.5, max: 2 }, price: null })
    expect(models[1]).toMatchObject({ durationMax: 30, formats: ["mp3", "wav"] })
  })

  it("lists transcription models", async () => {
    const { fetch } = fetchFor()
    const models = await createReplicateAdapter({ fetch }).listModels(KEY, "transcript")
    expect(models).toHaveLength(1)
    expect(models[0]).toMatchObject({ id: "openai/whisper", kind: "transcript", audioInput: "required", languages: ["en", "ru"], timestamps: ["segments"] })
  })

  it("classifies music-collection models that say sound effects", () => {
    expect(classifyReplicateAudio("ai-music-generation", "a/b", "Foley and sound effects")).toBe("sfx")
    expect(classifyReplicateAudio("ai-music-generation", "a/b", null)).toBe("music")
    expect(classifyReplicateAudio("text-to-speech", "a/b", "music")).toBe("speech")
  })
})

describe("replicate audio jobs", () => {
  it("submits a speech prediction by version and an official model by name", async () => {
    const { fetch, calls } = fetchFor()
    const adapter = createReplicateAdapter({ fetch })
    const models = await adapter.listModels(KEY, "audio")
    await adapter.submit(KEY, models[0]!, req({ kind: "audio", audioKind: "speech", prompt: "hello", count: 1, voice: "bf_emma", speed: 1.2 }), inputs(), NEVER_ABORTED)
    expect(calls.at(-1)).toMatchObject({ url: "https://api.replicate.com/v1/predictions", body: { version: "kokoro-82m-v1", input: { text: "hello", voice: "bf_emma", speed: 1.2 } }, headers: { "cancel-after": "20m" } })
    await adapter.submit(KEY, models[1]!, req({ kind: "audio", audioKind: "music", prompt: "lofi", count: 1, duration: 20, format: "mp3" }), inputs(), NEVER_ABORTED)
    expect(calls.at(-1)).toMatchObject({ url: "https://api.replicate.com/v1/models/meta/musicgen/predictions", body: { input: { prompt: "lofi", duration: 20, output_format: "mp3" } } })
  })

  it("reads an audio output URL", async () => {
    const { fetch } = mockFetch(() => ({ json: { status: "succeeded", output: "https://replicate.delivery/x/out.wav" } }))
    expect(await createReplicateAdapter({ fetch }).poll(KEY, { id: "p" })).toEqual({ state: "done", files: [{ kind: "url", url: "https://replicate.delivery/x/out.wav" }], costUsd: null })
  })

  it("transcribes: a small file as a data URL, the result parsed with the chunk offset", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rep-audio-"))
    const path = join(dir, "a.ogg")
    await writeFile(path, Buffer.from("ogg-bytes"))
    const { fetch, calls } = fetchFor()
    const adapter = createReplicateAdapter({ fetch })
    const [m] = await adapter.listModels(KEY, "transcript")
    const submitted = await adapter.submit(KEY, m!, req({ kind: "transcript", prompt: "Anna, Boris", count: 1, language: "ru" }), inputs([], { mime: "audio/ogg", path, durationSec: 20, offsetSec: 60 }), NEVER_ABORTED)
    expect(calls.at(-1)!.body).toEqual({ input: { audio: `data:audio/ogg;base64,${Buffer.from("ogg-bytes").toString("base64")}`, language: "ru", initial_prompt: "Anna, Boris" } })
    expect(submitted).toEqual({ state: "pending", ref: { id: "p1", kind: "transcript", offsetSec: "60", durationSec: "20" } })
    const poll = createReplicateAdapter({ fetch: mockFetch(() => ({ json: { status: "succeeded", output: { detected_language: "ru", transcription: "Привет", segments: [{ start: 0, end: 2, text: " Привет" }] } } })).fetch })
    expect(await poll.poll(KEY, (submitted as { ref: Record<string, string> }).ref)).toMatchObject({ state: "done", files: [], transcript: { language: "ru", text: "Привет", durationSec: 20, segments: [{ start: 60, end: 62, text: "Привет", speaker: null }], words: null } })
  })

  it("sends a large file through the files API and only accepts a Replicate URL back", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rep-audio-"))
    const path = join(dir, "big.mp3")
    await writeFile(path, Buffer.alloc(2 * 1024 * 1024, 3))
    const { fetch, calls } = fetchFor()
    const adapter = createReplicateAdapter({ fetch })
    const [m] = await adapter.listModels(KEY, "transcript")
    await adapter.submit(KEY, m!, req({ kind: "transcript", prompt: "", count: 1 }), inputs([], { mime: "audio/mpeg", path, durationSec: 100, offsetSec: 0 }), NEVER_ABORTED)
    const upload = calls.find((c) => c.url.endsWith("/files"))!
    expect(upload.form!.get("content")).toBeInstanceOf(Blob)
    expect(upload.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(calls.at(-1)!.body).toEqual({ input: { audio: "https://api.replicate.com/v1/files/f1" } })

    const evil = mockFetch(({ url }) => (url.endsWith("/files") ? { json: { urls: { get: "https://evil.example.com/f" } } } : { json: { id: "p" } }))
    const second = createReplicateAdapter({ fetch: (...a) => (String(a[0]).includes("collections") ? fetchFor().fetch(...a) : evil.fetch(...a)) })
    const [m2] = await second.listModels(KEY, "transcript")
    await expect(second.submit(KEY, m2!, req({ kind: "transcript", prompt: "", count: 1 }), inputs([], { mime: "audio/mpeg", path, durationSec: 1, offsetSec: 0 }), NEVER_ABORTED)).rejects.toMatchObject({ code: "provider-error" })
    expect(evil.calls.some((c) => c.url.includes("/predictions"))).toBe(false)
  })

  it("fails a transcription whose output has no known shape", async () => {
    const { fetch } = mockFetch(() => ({ json: { status: "succeeded", output: { weird: 1 } } }))
    expect(await createReplicateAdapter({ fetch }).poll(KEY, { id: "p", kind: "transcript" })).toMatchObject({ state: "failed" })
  })
})
