import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { StudioModel } from "../../../../../shared/studio"
import { StudioFailure } from "../../errors"
import { createOpenAiAdapter, mapOpenAiAudioModel } from "../openai"
import { KEY, mockFetch } from "./fetch-mock"
import { inputs, NEVER_ABORTED, req } from "./request-fixtures"

const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(40, 1)])
const audioResponse = () => new Response(new Uint8Array(MP3), { headers: { "content-type": "audio/mpeg" } })
let dir = ""
let clip = ""
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "studio-openai-adapter-"))
  clip = join(dir, "clip.mp3")
  writeFileSync(clip, MP3)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const speechModel = (id: string): StudioModel => mapOpenAiAudioModel(id, "audio")!
const transcribeModel = (id: string): StudioModel => mapOpenAiAudioModel(id, "transcript")!
const input = { mime: "audio/mpeg", path: "", durationSec: 5, offsetSec: 0 }
const code = async (p: Promise<unknown>) => ((await p.then(() => null, (e) => e)) as StudioFailure).code

describe("OpenAI audio models", () => {
  it("lists speech and transcription models with their capabilities and prices, and nothing else", async () => {
    const { fetch } = mockFetch(() => ({ json: { data: [{ id: "gpt-4o" }, { id: "tts-1" }, { id: "tts-1-hd" }, { id: "gpt-4o-mini-tts" }, { id: "whisper-1" }, { id: "gpt-4o-transcribe" }, { id: "gpt-image-2" }, { id: "tts-1-extra" }] } }))
    const adapter = createOpenAiAdapter({ fetch })
    const speech = await adapter.listModels(KEY, "audio")
    expect(speech.map((m) => m.id)).toEqual(["tts-1", "tts-1-hd", "gpt-4o-mini-tts"])
    expect(speech[0]).toMatchObject({ kind: "audio", audioKind: "speech", provider: "openai", textMax: 4096, instructions: false, speed: { min: 0.25, max: 4 }, price: { unit: "kchars", usd: 0.015, estimated: true } })
    expect(speech[0]!.voices.map((v) => v.id)).not.toContain("ballad")
    expect(speech[2]).toMatchObject({ instructions: true, speed: null })
    expect(speech[2]!.voices.map((v) => v.id)).toContain("ballad")
    const text = await adapter.listModels(KEY, "transcript")
    expect(text.map((m) => m.id)).toEqual(["whisper-1", "gpt-4o-transcribe"])
    expect(text[0]).toMatchObject({ kind: "transcript", audioInput: "required", timestamps: ["segments", "words"], maxInputBytes: 24 * 1024 * 1024, price: { unit: "minute", usd: 0.006 } })
    expect(text[1]!.timestamps).toEqual([])
    expect((await adapter.listModels(KEY, "image")).map((m) => m.id)).toEqual(["gpt-image-2"])
  })
})

describe("OpenAI speech", () => {
  it("posts the model, text, voice and mapped format, and returns bytes", async () => {
    const { fetch, calls } = mockFetch(audioResponse)
    const result = await createOpenAiAdapter({ fetch }).submit(KEY, speechModel("tts-1"), req({ kind: "audio", audioKind: "speech", prompt: "hello", count: 1, voice: "nova", speed: 1.25, format: "ogg", instructions: "whisper" }), inputs(), NEVER_ABORTED)
    expect(calls[0]).toMatchObject({ url: "https://api.openai.com/v1/audio/speech", method: "POST", headers: { authorization: `Bearer ${KEY}` } })
    // tts-1 takes no instructions; ogg is OpenAI's "opus".
    expect(calls[0]!.body).toEqual({ model: "tts-1", input: "hello", voice: "nova", response_format: "opus", speed: 1.25 })
    expect(result).toMatchObject({ state: "done", costUsd: null, files: [{ kind: "bytes" }] })
    expect(result.state === "done" && result.files[0]!.kind === "bytes" && result.files[0].bytes.equals(MP3)).toBe(true)
  })

  it("sends instructions to gpt-4o-mini-tts, never a speed, and defaults the voice and format", async () => {
    const { fetch, calls } = mockFetch(audioResponse)
    await createOpenAiAdapter({ fetch }).submit(KEY, speechModel("gpt-4o-mini-tts"), req({ kind: "audio", audioKind: "speech", prompt: "hello", count: 1, speed: 1.5, instructions: "calm" }), inputs(), NEVER_ABORTED)
    expect(calls[0]!.body).toEqual({ model: "gpt-4o-mini-tts", input: "hello", voice: "alloy", response_format: "mp3", instructions: "calm" })
  })

  it("refuses empty text before calling and maps API errors", async () => {
    const quiet = mockFetch(audioResponse)
    expect(await code(createOpenAiAdapter({ fetch: quiet.fetch }).submit(KEY, speechModel("tts-1"), req({ kind: "audio", audioKind: "speech", prompt: "  ", count: 1 }), inputs(), NEVER_ABORTED))).toBe("bad-request")
    expect(quiet.calls).toHaveLength(0)
    const bad = mockFetch(() => ({ status: 429, json: { error: { message: "Rate limit reached" } } }))
    expect(await code(createOpenAiAdapter({ fetch: bad.fetch }).submit(KEY, speechModel("tts-1"), req({ kind: "audio", audioKind: "speech", prompt: "x", count: 1 }), inputs(), NEVER_ABORTED))).toBe("rate-limited")
  })

  it("stops when the job is canceled", async () => {
    const controller = new AbortController()
    const hang = (async (_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))) as typeof fetch
    const pending = createOpenAiAdapter({ fetch: hang }).submit(KEY, speechModel("tts-1"), req({ kind: "audio", audioKind: "speech", prompt: "x", count: 1 }), inputs(), controller.signal)
    setTimeout(() => controller.abort(), 20)
    expect(await code(pending)).toBe("canceled")
  })
})

describe("OpenAI transcription", () => {
  const VERBOSE = { text: "hi there", language: "english", duration: 3, segments: [{ start: 0, end: 3, text: "hi there" }], words: [{ word: "hi", start: 0, end: 1 }, { word: "there", start: 1, end: 3 }] }

  it("uploads the file as multipart and asks whisper-1 for verbose_json with words", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: VERBOSE }))
    const result = await createOpenAiAdapter({ fetch }).submit(KEY, transcribeModel("whisper-1"), req({ kind: "transcript", prompt: "Gora, Studio", count: 1, language: "en", timestamps: "words" }), inputs([], { ...input, path: clip }), NEVER_ABORTED)
    const call = calls[0]!
    expect(call.url).toBe("https://api.openai.com/v1/audio/transcriptions")
    expect(call.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(call.headers["content-type"]).toBeUndefined()
    expect(call.form!.get("model")).toBe("whisper-1")
    expect(call.form!.get("response_format")).toBe("verbose_json")
    expect(call.form!.get("language")).toBe("en")
    expect(call.form!.get("prompt")).toBe("Gora, Studio")
    expect(call.form!.getAll("timestamp_granularities[]")).toEqual(["segment", "word"])
    expect((call.form!.get("file") as File).name).toBe("audio.mp3")
    expect(result).toMatchObject({ state: "done", files: [], costUsd: null })
    expect(result.state === "done" && result.transcript).toMatchObject({ text: "hi there", segments: [{ start: 0, end: 3 }], words: [{ word: "hi" }, { word: "there" }] })
  })

  it("asks only for segments unless words were requested", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: VERBOSE }))
    const result = await createOpenAiAdapter({ fetch }).submit(KEY, transcribeModel("whisper-1"), req({ kind: "transcript", prompt: "", count: 1 }), inputs([], { ...input, path: clip }), NEVER_ABORTED)
    expect(calls[0]!.form!.getAll("timestamp_granularities[]")).toEqual(["segment"])
    expect(calls[0]!.form!.has("prompt")).toBe(false)
    expect(result.state === "done" && result.transcript?.words).toBeNull()
  })

  it("asks gpt-4o models for plain json, which has no times", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: { text: "hello" } }))
    const result = await createOpenAiAdapter({ fetch }).submit(KEY, transcribeModel("gpt-4o-transcribe"), req({ kind: "transcript", prompt: "", count: 1, timestamps: "words" }), inputs([], { ...input, path: clip, offsetSec: 30 }), NEVER_ABORTED)
    expect(calls[0]!.form!.get("response_format")).toBe("json")
    expect(calls[0]!.form!.has("timestamp_granularities[]")).toBe(false)
    expect(result.state === "done" && result.transcript).toMatchObject({ text: "hello", segments: [], words: null })
  })

  it("fails without audio, and maps a too-large file", async () => {
    const quiet = mockFetch(() => ({ json: VERBOSE }))
    expect(await code(createOpenAiAdapter({ fetch: quiet.fetch }).submit(KEY, transcribeModel("whisper-1"), req({ kind: "transcript", prompt: "", count: 1 }), inputs(), NEVER_ABORTED))).toBe("bad-request")
    expect(quiet.calls).toHaveLength(0)
    const big = mockFetch(() => ({ status: 413, json: { error: { message: "Maximum content size limit (26214400) exceeded" } } }))
    expect(await code(createOpenAiAdapter({ fetch: big.fetch }).submit(KEY, transcribeModel("whisper-1"), req({ kind: "transcript", prompt: "", count: 1 }), inputs([], { ...input, path: clip }), NEVER_ABORTED))).toBe("bad-request")
  })
})
