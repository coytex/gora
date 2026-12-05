import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { classifyFalAudio, createFalAdapter, falPrice } from "../fal"
import { KEY, mockFetch } from "./fetch-mock"
import { inputs, NEVER_ABORTED, req } from "./request-fixtures"

const entry = (endpoint: string, display: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  endpoint_id: endpoint,
  metadata: { display_name: display, description: `${display} model`, status: "active", ...extra },
  openapi: {
    paths: { [`/${endpoint}`]: { post: { requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Input" } } } } } } },
    components: { schemas: { Input: input } },
  },
})

const eleven = entry("fal-ai/elevenlabs/tts/eleven-v3", "Eleven v3", {
  properties: { text: { type: "string" }, voice: { type: "string", default: "Rachel" }, language_code: { type: "string" }, output_format: { type: "string", enum: ["mp3_22050_32", "mp3_44100_128", "mp3_44100_192"] }, timestamps: { type: "boolean" } },
  required: ["text"],
})
const music = entry("fal-ai/elevenlabs/music", "Eleven Music", { properties: { prompt: { type: "string" }, music_length_ms: { type: "integer", minimum: 3000, maximum: 600000 }, force_instrumental: { type: "boolean" } }, required: ["prompt"] })
const sfx = entry("fal-ai/stable-audio-25/text-to-audio", "Stable Audio 2.5", { properties: { prompt: { type: "string" }, seconds_total: { type: "integer", maximum: 190 }, seed: { type: "integer" } }, required: ["prompt"] })
const speechInAudioCategory = entry("fal-ai/some/tts", "Some TTS", { properties: { text: { type: "string" } }, required: ["text"] })
const unknownAudio = entry("fal-ai/mystery/audio-thing", "Mystery", { properties: { prompt: { type: "string" } }, required: ["prompt"] })
const cloneOnly = entry("fal-ai/clone-tts", "Clone", { properties: { text: { type: "string" }, ref_voice: { type: "string" } }, required: ["text", "ref_voice"] })
const scribe = entry("fal-ai/elevenlabs/speech-to-text/scribe-v2", "Scribe v2", { properties: { audio_url: { type: "string" }, language_code: { type: "string" }, diarize: { type: "boolean", default: true }, tag_audio_events: { type: "boolean" }, keyterms: { type: "array", items: { type: "string" } } }, required: ["audio_url"] })

function catalogFetch() {
  return mockFetch(({ url }) => {
    if (url.includes("/models/pricing")) return { json: { prices: [{ endpoint_id: "fal-ai/elevenlabs/tts/eleven-v3", unit_price: 0.12, unit: "1000 characters", currency: "USD" }, { endpoint_id: "fal-ai/stable-audio-25/text-to-audio", unit_price: 0.2, unit: "minutes", currency: "USD" }, { endpoint_id: "fal-ai/elevenlabs/speech-to-text/scribe-v2", unit_price: 0.00013, unit: "seconds", currency: "USD" }] } }
    if (url.includes("category=text-to-speech")) return { json: { models: [eleven, cloneOnly], has_more: false } }
    if (url.includes("category=text-to-audio")) return { json: { models: [music, sfx, speechInAudioCategory, unknownAudio, eleven], has_more: false } }
    if (url.includes("category=speech-to-text")) return { json: { models: [scribe], has_more: false } }
    return { status: 404, json: {} }
  })
}

describe("fal audio catalog", () => {
  it("lists speech, music and sfx from the speech and text-to-audio categories, sorted by the data table", async () => {
    const { fetch, calls } = catalogFetch()
    const models = await createFalAdapter({ fetch }).listModels(KEY, "audio")
    expect(calls.map((c) => c.url).filter((u) => u.includes("/models?")).map((u) => /category=([\w-]+)/.exec(u)![1])).toEqual(["text-to-speech", "text-to-audio"])
    // A model in both categories shows once; an unclassifiable one and one that needs a reference voice are left out.
    expect(models.map((m) => [m.id, m.audioKind])).toEqual([
      ["fal-ai/elevenlabs/tts/eleven-v3", "speech"], ["fal-ai/elevenlabs/music", "music"], ["fal-ai/stable-audio-25/text-to-audio", "sfx"], ["fal-ai/some/tts", "speech"],
    ])
    expect(models[0]).toMatchObject({ kind: "audio", provider: "fal", maxCount: 1, formats: ["mp3"], price: { unit: "kchars", usd: 0.12 } })
    expect(models[0]!.voices.map((v) => v.id)).toContain("Aria")
    expect(models[1]).toMatchObject({ instrumental: true, durationMax: 600, price: { unit: "second", usd: 0.01, estimated: true } })
    // The API's per-minute price of generated audio becomes a per-second estimate.
    expect(models[2]!.price).toEqual({ unit: "second", usd: 0.2 / 60, estimated: true })
    expect(models[2]!.durationMax).toBe(190)
  })

  it("lists transcription models with a per-minute price from the per-second one", async () => {
    const { fetch } = catalogFetch()
    const [scribeModel] = await createFalAdapter({ fetch }).listModels(KEY, "transcript")
    expect(scribeModel).toMatchObject({ id: "fal-ai/elevenlabs/speech-to-text/scribe-v2", kind: "transcript", audioInput: "required", diarize: true, timestamps: ["segments", "words"] })
    expect(scribeModel!.price!.unit).toBe("minute")
    expect(scribeModel!.price!.usd).toBeCloseTo(0.0078, 5)
  })

  it("falls back to the table's price when the pricing call fails", async () => {
    const { fetch } = mockFetch(({ url }) => (url.includes("/models/pricing") ? { status: 500, json: {} } : url.includes("category=speech-to-text") ? { json: { models: [scribe], has_more: false } } : { json: { models: [], has_more: false } }))
    const [m] = await createFalAdapter({ fetch }).listModels(KEY, "transcript")
    expect(m!.price).toEqual({ unit: "minute", usd: 0.008 })
  })

  it("prices audio units", () => {
    expect(falPrice("characters", 0.0001, "audio")).toEqual({ unit: "kchars", usd: 0.1 })
    expect(falPrice("1k characters", 0.1, "audio")).toEqual({ unit: "kchars", usd: 0.1 })
    expect(falPrice("minutes", 0.6, "audio")).toEqual({ unit: "second", usd: 0.01, estimated: true })
    expect(falPrice("seconds", 0.015, "audio")).toEqual({ unit: "second", usd: 0.015 })
    expect(falPrice("minutes", 0.008, "transcript")).toEqual({ unit: "minute", usd: 0.008 })
    expect(falPrice("images", 0.03)).toEqual({ unit: "image", usd: 0.03 })
  })

  it("classifies by table, category and keywords", () => {
    expect(classifyFalAudio("fal-ai/x", "text-to-speech", "X", [])).toBe("speech")
    expect(classifyFalAudio("fal-ai/x/sound-effects", "text-to-audio", "X", [])).toBe("sfx")
    expect(classifyFalAudio("fal-ai/y", "text-to-audio", "Song maker", [])).toBe("music")
    expect(classifyFalAudio("fal-ai/z", "text-to-audio", "Z", ["sfx"])).toBe("sfx")
    expect(classifyFalAudio("fal-ai/z", "text-to-audio", "Z", [])).toBeNull()
  })
})

describe("fal audio jobs", () => {
  async function listed(kind: "audio" | "transcript") {
    const catalog = catalogFetch()
    const queue = mockFetch(({ url }) => (url.includes("storage/upload/initiate")
      ? { json: { upload_url: "https://upload.fal.media/put/1", file_url: "https://v3.fal.media/files/in.mp3" } }
      : { json: { request_id: "r1", status_url: "https://queue.fal.run/m/requests/r1/status", response_url: "https://queue.fal.run/m/requests/r1", cancel_url: "https://queue.fal.run/m/requests/r1/cancel" } }))
    const adapter = createFalAdapter({ fetch: (...args) => (String(args[0]).includes("queue.fal.run") || String(args[0]).includes("fal.media") || String(args[0]).includes("rest.alpha") ? queue.fetch(...args) : catalog.fetch(...args)) })
    const models = await adapter.listModels(KEY, kind)
    return { adapter, models, queue }
  }

  it("submits a speech request with the schema's field names", async () => {
    const { adapter, models, queue } = await listed("audio")
    const result = await adapter.submit(KEY, models[0]!, req({ kind: "audio", audioKind: "speech", prompt: "Привет", count: 1, voice: "Aria", language: "ru", format: "mp3" }), inputs(), NEVER_ABORTED)
    expect(queue.calls[0]).toMatchObject({ url: "https://queue.fal.run/fal-ai/elevenlabs/tts/eleven-v3", body: { text: "Привет", voice: "Aria", language_code: "ru", output_format: "mp3_44100_128" } })
    // Speech has no transcript reference.
    expect(result).toMatchObject({ state: "pending", ref: { requestId: "r1" } })
    expect((result as { ref: Record<string, string> }).ref.kind).toBeUndefined()
  })

  it("converts a music duration from seconds to the model's milliseconds", async () => {
    const { adapter, models, queue } = await listed("audio")
    await adapter.submit(KEY, models.find((m) => m.audioKind === "music")!, req({ kind: "audio", audioKind: "music", prompt: "calm piano", count: 1, duration: 45, instrumental: true }), inputs(), NEVER_ABORTED)
    expect(queue.calls[0]!.body).toEqual({ prompt: "calm piano", music_length_ms: 45000, force_instrumental: true })
  })

  it("polls an audio job to a URL file", async () => {
    const { fetch } = mockFetch(({ url }) => (url.endsWith("/status") ? { json: { status: "COMPLETED" } } : { json: { audio: { url: "https://v3.fal.media/files/o.mp3", content_type: "audio/mpeg" } } }))
    const done = await createFalAdapter({ fetch }).poll(KEY, { requestId: "r", statusUrl: "https://queue.fal.run/m/requests/r/status", resultUrl: "https://queue.fal.run/m/requests/r" })
    expect(done).toEqual({ state: "done", files: [{ kind: "url", url: "https://v3.fal.media/files/o.mp3" }], costUsd: null })
  })

  it("sends a small input recording as a data URL and reads the transcript with the chunk offset", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fal-audio-"))
    const path = join(dir, "a.mp3")
    await writeFile(path, Buffer.from("fake-audio-bytes"))
    const { adapter, models, queue } = await listed("transcript")
    const audio = { mime: "audio/mpeg", path, durationSec: 30, offsetSec: 600 }
    const submitted = await adapter.submit(KEY, models[0]!, req({ kind: "transcript", prompt: "", count: 1, diarize: false, timestamps: "words", language: "en" }), inputs([], audio), NEVER_ABORTED)
    expect(queue.calls[0]!.body).toEqual({ audio_url: `data:audio/mpeg;base64,${Buffer.from("fake-audio-bytes").toString("base64")}`, diarize: false, language_code: "en" })
    expect(submitted).toMatchObject({ state: "pending", ref: { kind: "transcript", offsetSec: "600", durationSec: "30", words: "1" } })

    const ref = (submitted as { ref: Record<string, string> }).ref
    const poll = createFalAdapter({ fetch: mockFetch(({ url }) => (url.endsWith("/status") ? { json: { status: "COMPLETED" } } : { json: { text: "Hello there.", language_code: "eng", words: [{ text: "Hello", start: 0, end: 0.4, type: "word" }, { text: "there.", start: 0.5, end: 1, type: "word" }] } })).fetch })
    const done = await poll.poll(KEY, ref)
    expect(done).toMatchObject({ state: "done", files: [], transcript: { text: "Hello there.", language: "eng", durationSec: 30, segments: [{ start: 600, end: 601, text: "Hello there.", speaker: null }], words: [{ word: "Hello", start: 600, end: 600.4 }, { word: "there.", start: 600.5, end: 601 }] } })
  })

  it("uploads a large recording to fal's storage first, without sending the key to the upload address", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fal-audio-"))
    const path = join(dir, "big.mp3")
    await writeFile(path, Buffer.alloc(4 * 1024 * 1024, 1))
    const { adapter, models, queue } = await listed("transcript")
    await adapter.submit(KEY, models[0]!, req({ kind: "transcript", prompt: "", count: 1 }), inputs([], { mime: "audio/mpeg", path, durationSec: 100, offsetSec: 0 }), NEVER_ABORTED)
    const [initiate, put, submit] = queue.calls
    expect(initiate).toMatchObject({ method: "POST", url: expect.stringContaining("https://rest.alpha.fal.ai/storage/upload/initiate"), headers: { authorization: `Key ${KEY}` }, body: { content_type: "audio/mpeg" } })
    expect(put).toMatchObject({ method: "PUT", url: "https://upload.fal.media/put/1", headers: { "content-type": "audio/mpeg" } })
    expect(put!.headers.authorization).toBeUndefined()
    expect(submit!.body).toMatchObject({ audio_url: "https://v3.fal.media/files/in.mp3" })
  })

  it("refuses a transcription without audio, and a transcript answer with none of the known shapes", async () => {
    const { adapter, models } = await listed("transcript")
    await expect(adapter.submit(KEY, models[0]!, req({ kind: "transcript", prompt: "", count: 1 }), inputs(), NEVER_ABORTED)).rejects.toMatchObject({ code: "bad-request" })
    const poll = createFalAdapter({ fetch: mockFetch(({ url }) => (url.endsWith("/status") ? { json: { status: "COMPLETED" } } : { json: { nope: true } })).fetch })
    expect(await poll.poll(KEY, { requestId: "r", statusUrl: "https://queue.fal.run/m/requests/r/status", resultUrl: "https://queue.fal.run/m/requests/r", kind: "transcript" })).toMatchObject({ state: "failed" })
  })
})
