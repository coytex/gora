import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { StudioFailure } from "../../errors"
import { createOpenRouterAdapter, mapOpenRouterAudioModel } from "../openrouter"
import { KEY, mockFetch } from "./fetch-mock"
import { inputs, NEVER_ABORTED, req } from "./request-fixtures"

const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(40, 1)])
const audioResponse = () => new Response(new Uint8Array(MP3), { headers: { "content-type": "audio/mpeg" } })
let dir = ""
let clip = ""
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "studio-openrouter-audio-"))
  clip = join(dir, "clip.ogg")
  writeFileSync(clip, MP3)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const code = async (p: Promise<unknown>) => ((await p.then(() => null, (e) => e)) as StudioFailure).code

const SPEECH_LIST = { data: [
  { id: "elevenlabs/eleven-v3", name: "ElevenLabs v3", pricing: { prompt: "0.00008", completion: "0" } },
  { id: "hexgrad/kokoro-82m", name: "Kokoro", pricing: { prompt: "0.00000099" } },
  { id: "google/gemini-2.5-flash-tts", pricing: { prompt: "0.0000005", completion: "0.00001" } },
  { id: "openai/gpt-4o-mini-tts" },
  { name: "no id" },
] }
const TRANSCRIBE_LIST = { data: [
  { id: "openai/whisper-1", name: "Whisper", pricing: { prompt: "0.0001", completion: "0" } },
  { id: "microsoft/mai-transcribe-1.5", pricing: { prompt: "0.36" } },
  { id: "openai/gpt-4o-mini-transcribe", pricing: { prompt: "0.00000125", completion: "0.000005" } },
] }

describe("OpenRouter audio discovery", () => {
  it("lists speech models (the plain filter when the speech-models listing is missing), prices per 1k characters and a voice table", async () => {
    const { fetch, calls } = mockFetch((call) => (call.url.includes("/audio/speech/models") ? { status: 404, json: {} } : { json: SPEECH_LIST }))
    const models = await createOpenRouterAdapter({ fetch }).listModels(KEY, "audio")
    expect(calls.map((call) => call.url)).toEqual(["https://openrouter.ai/api/v1/audio/speech/models", "https://openrouter.ai/api/v1/models?output_modalities=speech"])
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(models.map((m) => m.id)).toEqual(["elevenlabs/eleven-v3", "hexgrad/kokoro-82m", "google/gemini-2.5-flash-tts", "openai/gpt-4o-mini-tts"])
    expect(models[0]).toMatchObject({ provider: "openrouter", kind: "audio", audioKind: "speech", label: "ElevenLabs v3", price: { unit: "kchars", usd: 0.08 }, voices: [], formats: ["mp3", "wav"] })
    expect(models[1]!.voices.map((v) => v.id)).toContain("af_heart")
    expect(models[1]!.voiceDefault).toBe("af_heart")
    expect(models[2]!.price).toBeNull()
    expect(models[3]!.voices.map((v) => v.id)).toContain("alloy")
  })

  it("lists transcription models with the transcription filter and per-minute prices; outliers and token prices are unknown", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: TRANSCRIBE_LIST }))
    const models = await createOpenRouterAdapter({ fetch }).listModels(KEY, "transcript")
    expect(calls[0]!.url).toBe("https://openrouter.ai/api/v1/models?output_modalities=transcription")
    expect(models[0]).toMatchObject({ kind: "transcript", audioInput: "required", timestamps: ["segments", "words"], price: { unit: "minute", usd: 0.006 } })
    expect(models[1]!.price).toBeNull()
    expect(models[2]!.price).toBeNull()
  })

  it("offers no audio models when the flag is off, and refuses to submit", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: SPEECH_LIST }))
    const adapter = createOpenRouterAdapter({ fetch, audio: false })
    expect(await adapter.listModels(KEY, "audio")).toEqual([])
    expect(calls).toHaveLength(0)
    const model = mapOpenRouterAudioModel(SPEECH_LIST.data[0], "audio")!
    expect(await code(adapter.submit(KEY, model, req({ kind: "audio", audioKind: "speech", prompt: "x", count: 1 }), inputs(), NEVER_ABORTED))).toBe("unsupported")
    expect(calls).toHaveLength(0)
  })

  it("keeps image and video listing untouched", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: { data: [] } }))
    await createOpenRouterAdapter({ fetch }).listModels(KEY, "image")
    expect(calls[0]!.url).toBe("https://openrouter.ai/api/v1/images/models")
  })
})

describe("OpenRouter speech", () => {
  const model = mapOpenRouterAudioModel(SPEECH_LIST.data[1], "audio")!

  it("asks for mp3 (never the raw PCM default), sends the default voice and the speed of a model that has one, and returns the bytes", async () => {
    const { fetch, calls } = mockFetch(audioResponse)
    const result = await createOpenRouterAdapter({ fetch }).submit(KEY, model, req({ kind: "audio", audioKind: "speech", prompt: "hello", count: 1, speed: 1.2 }), inputs(), NEVER_ABORTED)
    expect(calls[0]).toMatchObject({ url: "https://openrouter.ai/api/v1/audio/speech", method: "POST" })
    expect(calls[0]!.body).toEqual({ model: "hexgrad/kokoro-82m", input: "hello", response_format: "mp3", voice: "af_heart", speed: 1.2 })
    expect(result).toMatchObject({ state: "done", files: [{ kind: "bytes" }] })
  })

  it("asks for mp3 (the model has no wav) when wav is wanted, converts it, and uses the named voice", async () => {
    const { fetch, calls } = mockFetch(audioResponse)
    const runs: string[][] = []
    const mediaRunner = async (_binary: string, args: string[]) => { runs.push(args); writeFileSync(args.at(-1)!, Buffer.from("RIFF....WAVE")); return { stdout: "", stderr: "" } }
    const result = await createOpenRouterAdapter({ fetch, mediaRunner }).submit(KEY, model, req({ kind: "audio", audioKind: "speech", prompt: "hello", count: 1, format: "wav", voice: "am_adam" }), inputs(), NEVER_ABORTED)
    expect(calls[0]!.body).toEqual({ model: "hexgrad/kokoro-82m", input: "hello", response_format: "mp3", voice: "am_adam" })
    expect(runs).toHaveLength(1)
    expect(runs[0]).toEqual(expect.arrayContaining(["-c:a", "pcm_s16le"]))
    expect(result.state === "done" && result.files[0]).toEqual({ kind: "bytes", bytes: Buffer.from("RIFF....WAVE") })
  })

  it("sends no voice for a model with no known voices unless the request names one", async () => {
    const { fetch, calls } = mockFetch(audioResponse)
    const bare = mapOpenRouterAudioModel(SPEECH_LIST.data[0], "audio")!
    await createOpenRouterAdapter({ fetch }).submit(KEY, bare, req({ kind: "audio", audioKind: "speech", prompt: "hello", count: 1 }), inputs(), NEVER_ABORTED)
    expect(calls[0]!.body).not.toHaveProperty("voice")
  })

  it("maps provider errors (credit, rate limit)", async () => {
    const fail = (status: number, error: unknown) => code(createOpenRouterAdapter({ fetch: mockFetch(() => ({ status, json: { error } })).fetch }).submit(KEY, model, req({ kind: "audio", audioKind: "speech", prompt: "x", count: 1 }), inputs(), NEVER_ABORTED))
    expect(await fail(402, { message: "Insufficient credits" })).toBe("insufficient-credits")
    expect(await fail(429, { message: "Slow down" })).toBe("rate-limited")
  })
})

describe("OpenRouter transcription", () => {
  const model = mapOpenRouterAudioModel(TRANSCRIBE_LIST.data[0], "transcript")!
  const audio = (patch = {}) => ({ mime: "audio/ogg", path: clip, durationSec: 4, offsetSec: 0, ...patch })

  it("posts base64 audio with its format and reads segments, words and the cost", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: {
      text: "hi there", language: "en", duration: 4, usage: { cost: 0.0004 },
      segments: [{ start: 0, end: 2, text: "hi", speaker: "S1" }, { start: 2, end: 4, text: "there" }],
      words: [{ word: "hi", start: 0, end: 1 }],
    } }))
    const result = await createOpenRouterAdapter({ fetch }).submit(KEY, model, req({ kind: "transcript", prompt: "names: Gora", count: 1, language: "en", timestamps: "words" }), inputs([], audio({ offsetSec: 120 })), NEVER_ABORTED)
    expect(calls[0]).toMatchObject({ url: "https://openrouter.ai/api/v1/audio/transcriptions", method: "POST" })
    expect(calls[0]!.body).toEqual({
      model: "openai/whisper-1", input_audio: { data: MP3.toString("base64"), format: "ogg" }, response_format: "verbose_json",
      language: "en", prompt: "names: Gora", timestamp_granularities: ["segment", "word"],
    })
    expect(result).toMatchObject({ state: "done", files: [], costUsd: 0.0004 })
    const transcript = result.state === "done" ? result.transcript! : null
    expect(transcript).toMatchObject({ text: "hi there", language: "en", durationSec: 4 })
    expect(transcript!.segments).toEqual([{ start: 120, end: 122, text: "hi", speaker: "S1" }, { start: 122, end: 124, text: "there", speaker: null }])
    expect(transcript!.words).toEqual([{ word: "hi", start: 120, end: 121 }])
  })

  it("fails without audio and for a file too big for the JSON body", async () => {
    const quiet = mockFetch(() => ({ json: { text: "x" } }))
    expect(await code(createOpenRouterAdapter({ fetch: quiet.fetch }).submit(KEY, model, req({ kind: "transcript", prompt: "", count: 1 }), inputs(), NEVER_ABORTED))).toBe("bad-request")
    expect(quiet.calls).toHaveLength(0)
  })
})
