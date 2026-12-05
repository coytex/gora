import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { StudioFailure } from "../../errors"
import { audioFormatOf, bearer, languageCode, listModels, parseAudioTranscript, speech, transcribe, type AudioEndpoint, type TranscribeCall } from "../openai-audio"
import { KEY } from "./fetch-mock"

interface Seen { method: string; url: string; headers: IncomingMessage["headers"]; body: Buffer }

/** A real HTTP server on loopback: the client under test uses the real fetch, so multipart framing and aborts are the real thing. */
let server: Server
let base = ""
let seen: Seen[] = []
let handler: (req: Seen, respond: (status: number, type: string, body: Buffer | string) => void) => void = () => {}
let dir = ""
let audioPath = ""
const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(40, 1)])

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "studio-openai-audio-"))
  audioPath = join(dir, "clip.mp3")
  writeFileSync(audioPath, MP3)
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", (c: Buffer) => chunks.push(c))
    req.on("end", () => {
      const record: Seen = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks) }
      seen.push(record)
      handler(record, (status, type, body) => {
        res.writeHead(status, { "content-type": type })
        res.end(typeof body === "string" ? body : new Uint8Array(body))
      })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  rmSync(dir, { recursive: true, force: true })
})

const endpoint = (): AudioEndpoint => ({ baseUrl: base, fetch, headers: bearer(KEY), key: KEY })
const reset = (h: typeof handler) => { seen = []; handler = h }
const json = (status: number, body: unknown) => (_r: Seen, respond: Parameters<typeof handler>[1]) => respond(status, "application/json", JSON.stringify(body))
const fail = async (promise: Promise<unknown>) => (await promise.then(() => null, (e) => e)) as StudioFailure

const call = (patch: Partial<TranscribeCall> = {}): TranscribeCall => ({
  model: "whisper-1", audio: { mime: "audio/mpeg", path: audioPath, durationSec: 5, offsetSec: 0 }, body: "multipart",
  responseFormat: "verbose_json", granularities: ["segment"], language: null, prompt: null, diarize: false, timeoutMs: 5000, ...patch,
})

describe("speech", () => {
  it("posts JSON with the bearer key and returns the audio bytes", async () => {
    reset((_r, respond) => respond(200, "audio/mpeg", MP3))
    const result = await speech(endpoint(), { body: { model: "tts-1", input: "hi", voice: "alloy" }, timeoutMs: 5000 })
    expect(result.bytes.equals(MP3)).toBe(true)
    expect(result.contentType).toBe("audio/mpeg")
    expect(seen[0]).toMatchObject({ method: "POST", url: "/v1/audio/speech" })
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(seen[0]!.headers["content-type"]).toBe("application/json")
    expect(JSON.parse(seen[0]!.body.toString())).toEqual({ model: "tts-1", input: "hi", voice: "alloy" })
  })

  it("maps provider errors and keeps the key out of the message", async () => {
    reset(json(401, { error: { message: `Incorrect API key provided: ${KEY}` } }))
    const failure = await fail(speech(endpoint(), { body: {}, timeoutMs: 5000 }))
    expect(failure.code).toBe("unauthorized")
    expect(failure.message).not.toContain(KEY)
    reset(json(429, { error: { code: "insufficient_quota", message: "quota" } }))
    expect((await fail(speech(endpoint(), { body: {}, timeoutMs: 5000 }))).code).toBe("insufficient-credits")
    reset(json(400, { error: { message: "Invalid voice" } }))
    expect((await fail(speech(endpoint(), { body: {}, timeoutMs: 5000 }))).code).toBe("bad-request")
  })

  it("refuses a JSON or empty answer to a speech request instead of storing it as audio", async () => {
    reset(json(200, { url: "https://example.com/a.mp3" }))
    expect((await fail(speech(endpoint(), { body: {}, timeoutMs: 5000 }))).code).toBe("provider-error")
    reset((_r, respond) => respond(200, "audio/mpeg", Buffer.alloc(0)))
    expect((await fail(speech(endpoint(), { body: {}, timeoutMs: 5000 }))).code).toBe("provider-error")
  })

  it("times out and cancels, and tells the two apart", async () => {
    reset(() => {})
    expect((await fail(speech(endpoint(), { body: {}, timeoutMs: 80 }))).code).toBe("timeout")
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 60)
    expect((await fail(speech(endpoint(), { body: {}, timeoutMs: 5000, signal: controller.signal }))).code).toBe("canceled")
  })

  it("reports an unreachable server", async () => {
    const dead: AudioEndpoint = { ...endpoint(), baseUrl: "http://127.0.0.1:1/v1" }
    expect((await fail(speech(dead, { body: {}, timeoutMs: 2000 }))).code).toBe("unreachable")
  })
})

describe("transcribe", () => {
  const VERBOSE = {
    text: "Привет мир", language: "russian", duration: 4.2,
    segments: [{ id: 0, start: 0, end: 1.5, text: " Привет" }, { id: 1, start: 1.5, end: 4.2, text: " мир", speaker: "A" }],
    words: [{ word: "Привет", start: 0, end: 1.4 }, { word: "мир", start: 1.6, end: 2 }],
  }

  it("sends multipart with the file, the fields and the granularities", async () => {
    reset(json(200, VERBOSE))
    const result = await transcribe(endpoint(), call({ granularities: ["segment", "word"], language: "ru-RU", prompt: "Gora" }))
    expect(seen[0]).toMatchObject({ method: "POST", url: "/v1/audio/transcriptions" })
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`)
    const form = await new Response(new Uint8Array(seen[0]!.body), { headers: { "content-type": seen[0]!.headers["content-type"]! } }).formData()
    expect(form.get("model")).toBe("whisper-1")
    expect(form.get("response_format")).toBe("verbose_json")
    expect(form.get("language")).toBe("ru")
    expect(form.get("prompt")).toBe("Gora")
    expect(form.getAll("timestamp_granularities[]")).toEqual(["segment", "word"])
    const file = form.get("file") as File
    expect(file.name).toBe("audio.mp3")
    expect(Buffer.from(await file.arrayBuffer()).equals(MP3)).toBe(true)
    expect(result.transcript).toMatchObject({ text: "Привет мир", language: "russian", durationSec: 4.2, truncated: false })
    expect(result.transcript.segments).toEqual([{ start: 0, end: 1.5, text: "Привет", speaker: null }, { start: 1.5, end: 4.2, text: "мир", speaker: "A" }])
    expect(result.transcript.words).toHaveLength(2)
    expect(result.costUsd).toBeNull()
  })

  it("asks for no granularities with plain json and leaves words null", async () => {
    reset(json(200, { text: "hello" }))
    const result = await transcribe(endpoint(), call({ responseFormat: "json", granularities: [] }))
    const form = await new Response(new Uint8Array(seen[0]!.body), { headers: { "content-type": seen[0]!.headers["content-type"]! } }).formData()
    expect(form.get("response_format")).toBe("json")
    expect(form.has("timestamp_granularities[]")).toBe(false)
    expect(form.has("language")).toBe(false)
    expect(result.transcript).toMatchObject({ text: "hello", segments: [], words: null, language: null })
  })

  it("sends the OpenRouter JSON body with base64 audio and reads the cost", async () => {
    reset(json(200, { ...VERBOSE, usage: { cost: 0.0042, seconds: 4 } }))
    const result = await transcribe(endpoint(), call({ model: "openai/whisper-1", body: "json-base64", granularities: ["segment", "word"], language: "en", diarize: true }))
    expect(seen[0]!.headers["content-type"]).toBe("application/json")
    expect(JSON.parse(seen[0]!.body.toString())).toEqual({
      model: "openai/whisper-1", input_audio: { data: MP3.toString("base64"), format: "mp3" }, response_format: "verbose_json",
      language: "en", timestamp_granularities: ["segment", "word"], diarize: true,
    })
    expect(result.costUsd).toBe(0.0042)
  })

  it("moves a chunk's times to its place in the whole recording", async () => {
    reset(json(200, VERBOSE))
    const { transcript } = await transcribe(endpoint(), call({ granularities: ["segment", "word"], audio: { mime: "audio/mpeg", path: audioPath, durationSec: 4.2, offsetSec: 600 } }))
    expect(transcript.segments.map((s) => [s.start, s.end])).toEqual([[600, 601.5], [601.5, 604.2]])
    expect(transcript.words![1]).toMatchObject({ start: 601.6, end: 602 })
  })

  it("accepts a plain-text answer and rejects an empty one", async () => {
    reset((_r, respond) => respond(200, "text/plain", "just text\n"))
    expect((await transcribe(endpoint(), call({ responseFormat: "json", granularities: [] }))).transcript.text).toBe("just text")
    reset((_r, respond) => respond(200, "text/plain", ""))
    expect((await fail(transcribe(endpoint(), call()))).code).toBe("provider-error")
  })

  it("maps errors, timeouts and cancel", async () => {
    reset(json(413, { error: { message: "File too large" } }))
    expect((await fail(transcribe(endpoint(), call()))).code).toBe("bad-request")
    reset(() => {})
    expect((await fail(transcribe(endpoint(), call({ timeoutMs: 80 })))).code).toBe("timeout")
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 60)
    expect((await fail(transcribe(endpoint(), call({ signal: controller.signal })))).code).toBe("canceled")
  })

  it("fails cleanly when the audio file is missing", async () => {
    reset(json(200, VERBOSE))
    const failure = await fail(transcribe(endpoint(), call({ audio: { mime: "audio/mpeg", path: join(dir, "missing.mp3"), durationSec: null, offsetSec: 0 } })))
    expect(failure).toBeInstanceOf(StudioFailure)
    expect(seen).toHaveLength(0)
  })
})

describe("parseAudioTranscript", () => {
  it("reads words from inside the segments when there is no top-level list", () => {
    const t = parseAudioTranscript({ text: "a b", segments: [{ start: 0, end: 1, text: "a b", words: [{ word: "a", start: 0, end: 0.4 }, { word: "b", start: 0.5, end: 1 }] }] }, { wantWords: true })
    expect(t.words).toEqual([{ word: "a", start: 0, end: 0.4 }, { word: "b", start: 0.5, end: 1 }])
  })
  it("drops words nobody asked for and segments without a start or text", () => {
    const t = parseAudioTranscript({ text: "x", words: [{ word: "x", start: 0, end: 1 }], segments: [{ start: 0, end: 1, text: " " }, { end: 2, text: "no start" }, { start: 1, end: 2, text: "ok" }] })
    expect(t.words).toBeNull()
    expect(t.segments).toEqual([{ start: 1, end: 2, text: "ok", speaker: null }])
  })
  it("builds the text from the segments when the provider sent none, and rejects an answer with neither", () => {
    expect(parseAudioTranscript({ segments: [{ start: 0, end: 1, text: "one" }, { start: 1, end: 2, text: "two" }] }).text).toBe("one two")
    expect(() => parseAudioTranscript({ language: "en" })).toThrow(StudioFailure)
    expect(() => parseAudioTranscript(null)).toThrow(StudioFailure)
  })
  it("keeps an empty text (silence) as a valid transcript", () => {
    expect(parseAudioTranscript({ text: "", duration: 3 })).toMatchObject({ text: "", segments: [], durationSec: 3 })
  })
})

describe("helpers", () => {
  it("reduces a language to its code and a MIME type to a format name", () => {
    expect(languageCode("ru-RU")).toBe("ru")
    expect(languageCode("EN")).toBe("en")
    expect(languageCode("Russian")).toBeNull()
    expect(languageCode(null)).toBeNull()
    expect(audioFormatOf("audio/mpeg")).toBe("mp3")
    expect(audioFormatOf("audio/x-wav")).toBe("wav")
    expect(audioFormatOf("audio/mp4")).toBe("m4a")
    expect(audioFormatOf("audio/ogg; codecs=opus")).toBe("ogg")
  })
  it("lists models from data, from models or from a bare array, with the query", async () => {
    reset(json(200, { data: [{ id: "a" }, "junk", { id: "b" }] }))
    expect((await listModels(endpoint(), { output_modalities: "speech" })).map((m) => m.id)).toEqual(["a", "b"])
    expect(seen[0]!.url).toBe("/v1/models?output_modalities=speech")
    reset(json(200, [{ id: "c" }]))
    expect((await listModels(endpoint())).map((m) => m.id)).toEqual(["c"])
    expect(seen[0]!.url).toBe("/v1/models")
  })
})
