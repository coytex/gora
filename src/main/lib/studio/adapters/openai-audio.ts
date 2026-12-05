/**
 * Студия: one client for any OpenAI-shaped audio endpoint (OpenAI itself, OpenRouter, a local speaches or gora-speech). It knows
 * the wire shapes (speech bytes, multipart or base64 transcription, verbose_json) and nothing about providers, prices or keys'
 * origin. Every failure is a `StudioFailure` with the key redacted. Never follows a redirect (the key is in the headers).
 */
import { openAsBlob } from "node:fs"
import { readFile } from "node:fs/promises"
import type { StudioTranscript, StudioTranscriptSegment, StudioTranscriptWord } from "../../../../shared/studio"
import { asFailure, failureFromHttp, StudioFailure } from "../errors"
import { asArray, asNumber, asString, isRecord, providerJson, type FetchLike, type Json } from "../http"
import type { StudioInputAudio } from "./types"

/** Where to call and how to sign. `headers` carries the Authorization (or X-Api-Key) a local engine wants; `key` only redacts. */
export interface AudioEndpoint {
  baseUrl: string
  fetch: FetchLike
  headers: Record<string, string>
  key: string
}

/** Speech comes back as bytes: nothing legitimate is bigger (10 minutes of wav at 48 kHz is ~55 MB). */
export const SPEECH_MAX_BYTES = 100 * 1024 * 1024
/** A base64 body is held in memory twice over: this is the largest file sent that way. */
export const BASE64_AUDIO_MAX_BYTES = 40 * 1024 * 1024
const ERROR_TEXT_MAX_BYTES = 64 * 1024

export const bearer = (key: string): Record<string, string> => ({ Authorization: `Bearer ${key}` })

const joinUrl = (endpoint: AudioEndpoint, path: string) => `${endpoint.baseUrl.replace(/\/+$/, "")}${path}`

/** The caller's cancel signal and a time limit as one signal; which one fired is told apart afterwards. */
function limited(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

function failedFetch(error: unknown, endpoint: AudioEndpoint, signal: AbortSignal | undefined): StudioFailure {
  if (signal?.aborted) return new StudioFailure("canceled", null)
  return asFailure(error, endpoint.key)
}

async function readBytes(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > maxBytes) throw new StudioFailure("too-large", "The provider's answer is too large")
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  }
  return Buffer.concat(chunks)
}

async function throwHttp(response: Response, endpoint: AudioEndpoint): Promise<never> {
  const text = (await readBytes(response, ERROR_TEXT_MAX_BYTES).catch(() => Buffer.alloc(0))).toString("utf8")
  let json: unknown = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  throw failureFromHttp(response.status, json, text.slice(0, 500), endpoint.key, response.headers.get("retry-after"))
}

// ---- speech ----

export interface SpeechCall {
  /** Extra JSON fields next to the standard ones (a provider's own, or the OpenRouter response_format). */
  body: Record<string, unknown>
  timeoutMs: number
  signal?: AbortSignal
}

export interface SpeechResult {
  bytes: Buffer
  /** The content type the provider sent; the stored type is always sniffed from the bytes. */
  contentType: string | null
}

/**
 * POST /audio/speech with a JSON body, answered with raw audio bytes. A JSON answer (an error with a 200, or a signed-URL
 * delivery) is not audio: it fails here instead of being stored as a broken file.
 */
export async function speech(endpoint: AudioEndpoint, call: SpeechCall): Promise<SpeechResult> {
  const signal = limited(call.signal, call.timeoutMs)
  try {
    const response = await endpoint.fetch(joinUrl(endpoint, "/audio/speech"), {
      method: "POST",
      headers: { Accept: "audio/*", "Content-Type": "application/json", ...endpoint.headers },
      body: JSON.stringify(call.body),
      redirect: "error",
      signal,
    })
    if (!response.ok) return await throwHttp(response, endpoint)
    const contentType = response.headers.get("content-type")
    if (contentType && /json|text\//i.test(contentType)) throw new StudioFailure("provider-error", "The provider did not return audio")
    const bytes = await readBytes(response, SPEECH_MAX_BYTES)
    if (bytes.length === 0) throw new StudioFailure("provider-error", "The provider returned no audio")
    return { bytes, contentType }
  } catch (error) {
    throw failedFetch(error, endpoint, call.signal)
  }
}

// ---- transcription ----

export type TranscribeBody = "multipart" | "json-base64"

export interface TranscribeCall {
  model: string
  audio: StudioInputAudio
  body: TranscribeBody
  /** "verbose_json" asks for times; "json" is for models that answer text only. */
  responseFormat: "json" | "verbose_json"
  /** Which times to ask for with verbose_json. */
  granularities: ("segment" | "word")[]
  language: string | null
  prompt: string | null
  diarize: boolean
  timeoutMs: number
  signal?: AbortSignal
}

export interface TranscribeResult {
  transcript: StudioTranscript
  /** The provider's own cost figure (OpenRouter `usage.cost`), when it gives one. */
  costUsd: number | null
}

/** ISO 639-1 from whatever the owner picked ("ru", "ru-RU", "Russian" is not accepted and is dropped). */
export function languageCode(value: string | null): string | null {
  const code = value?.trim().toLowerCase().split(/[-_]/)[0] ?? ""
  return /^[a-z]{2,3}$/.test(code) ? code : null
}

/** The `format` an OpenRouter `input_audio` names, from a MIME type. */
export function audioFormatOf(mime: string): string {
  const subtype = mime.toLowerCase().split(";")[0]!.split("/")[1] ?? "mp3"
  const map: Record<string, string> = { mpeg: "mp3", "x-wav": "wav", wave: "wav", mp4: "m4a", "x-m4a": "m4a", quicktime: "mp4", "x-flac": "flac" }
  return map[subtype] ?? subtype
}

const EXTENSION_BY_FORMAT: Record<string, string> = { mp3: "mp3", wav: "wav", ogg: "ogg", opus: "ogg", flac: "flac", m4a: "m4a", aac: "aac", webm: "webm", mp4: "mp4" }

async function fileBlob(audio: StudioInputAudio): Promise<Blob> {
  // openAsBlob reads the file lazily, so a 25 MB chunk is not held in memory by us; older runtimes fall back to reading it.
  if (typeof openAsBlob === "function") return openAsBlob(audio.path, { type: audio.mime })
  return new Blob([new Uint8Array(await readFile(audio.path))], { type: audio.mime })
}

function shiftTime(value: number | null, offsetSec: number): number | null {
  return value === null ? null : Math.round((value + offsetSec) * 1000) / 1000
}

function readSegments(list: unknown[], offsetSec: number): StudioTranscriptSegment[] {
  return list.flatMap((entry): StudioTranscriptSegment[] => {
    if (!isRecord(entry)) return []
    const text = asString(entry.text)?.trim()
    const start = shiftTime(asNumber(entry.start), offsetSec)
    const end = shiftTime(asNumber(entry.end), offsetSec)
    if (!text || start === null) return []
    return [{ start, end: end ?? start, text, speaker: asString(entry.speaker) }]
  })
}

function readWords(list: unknown[], offsetSec: number): StudioTranscriptWord[] {
  return list.flatMap((entry): StudioTranscriptWord[] => {
    if (!isRecord(entry)) return []
    const word = asString(entry.word) ?? asString(entry.text)
    const start = shiftTime(asNumber(entry.start), offsetSec)
    const end = shiftTime(asNumber(entry.end), offsetSec)
    if (!word || start === null) return []
    return [{ start, end: end ?? start, word: word.trim() }]
  })
}

/**
 * A transcription answer (`json` or `verbose_json`) as a transcript in seconds. `offsetSec` moves every time of a chunk to its
 * place in the whole recording. Words come from the top level or from inside the segments; they stay null unless `wantWords`
 * and the provider gave some. `durationSec` is the chunk's own duration (the caller joins chunks).
 */
export function parseAudioTranscript(json: unknown, options: { offsetSec?: number; wantWords?: boolean } = {}): StudioTranscript {
  if (!isRecord(json)) throw new StudioFailure("provider-error", "The provider returned no transcript")
  const offset = options.offsetSec ?? 0
  const segmentsRaw = asArray(json.segments)
  const segments = readSegments(segmentsRaw, offset)
  const text = (typeof json.text === "string" ? json.text : segments.map((s) => s.text).join(" ")).trim()
  if (typeof json.text !== "string" && segments.length === 0) throw new StudioFailure("provider-error", "The provider returned no transcript")
  let words: StudioTranscriptWord[] | null = null
  if (options.wantWords) {
    const top = readWords(asArray(json.words), offset)
    const nested = top.length ? top : readWords(segmentsRaw.flatMap((s) => (isRecord(s) ? asArray(s.words) : [])), offset)
    words = nested.length ? nested : null
  }
  const language = asString(json.language)
  return { language: language ? language.trim() : null, durationSec: asNumber(json.duration), text, segments, words, truncated: false }
}

/** POST /audio/transcriptions, as multipart (OpenAI, speaches) or as the OpenRouter JSON body with the audio in base64. */
export async function transcribe(endpoint: AudioEndpoint, call: TranscribeCall): Promise<TranscribeResult> {
  const signal = limited(call.signal, call.timeoutMs)
  try {
    const language = languageCode(call.language)
    let body: BodyInit
    const headers: Record<string, string> = { Accept: "application/json", ...endpoint.headers }
    if (call.body === "multipart") {
      const form = new FormData()
      form.set("model", call.model)
      form.set("response_format", call.responseFormat)
      if (language) form.set("language", language)
      if (call.prompt) form.set("prompt", call.prompt)
      if (call.responseFormat === "verbose_json") for (const g of call.granularities) form.append("timestamp_granularities[]", g)
      const extension = EXTENSION_BY_FORMAT[audioFormatOf(call.audio.mime)] ?? "mp3"
      form.set("file", await fileBlob(call.audio), `audio.${extension}`)
      body = form
    } else {
      const data = await readFile(call.audio.path)
      if (data.length > BASE64_AUDIO_MAX_BYTES) throw new StudioFailure("input-too-long", "The audio is too large for one request")
      headers["Content-Type"] = "application/json"
      body = JSON.stringify({
        model: call.model,
        input_audio: { data: data.toString("base64"), format: audioFormatOf(call.audio.mime) },
        response_format: call.responseFormat,
        ...(language ? { language } : {}),
        ...(call.prompt ? { prompt: call.prompt } : {}),
        ...(call.responseFormat === "verbose_json" ? { timestamp_granularities: call.granularities } : {}),
        ...(call.diarize && call.responseFormat === "verbose_json" ? { diarize: true } : {}),
      })
    }
    const response = await endpoint.fetch(joinUrl(endpoint, "/audio/transcriptions"), { method: "POST", headers, body, redirect: "error", signal })
    if (!response.ok) return await throwHttp(response, endpoint)
    const raw = (await readBytes(response, 64 * 1024 * 1024)).toString("utf8")
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      // response_format=text style servers answer plain text.
      json = raw.trim() ? { text: raw } : null
    }
    const transcript = parseAudioTranscript(json, { offsetSec: call.audio.offsetSec, wantWords: call.granularities.includes("word") })
    const usage = isRecord(json) && isRecord(json.usage) ? asNumber(json.usage.cost) : null
    return { transcript, costUsd: usage }
  } catch (error) {
    throw failedFetch(error, endpoint, call.signal)
  }
}

// ---- images ----

/** POST /images/generations asking for base64 (a local sd.cpp, or any OpenAI-shaped image server). Returns the decoded files. */
export async function images(endpoint: AudioEndpoint, call: { body: Record<string, unknown>; timeoutMs: number; maxBytes: number }): Promise<Buffer[]> {
  const reply = await providerJson({
    fetch: endpoint.fetch, url: joinUrl(endpoint, "/images/generations"), headers: endpoint.headers, key: endpoint.key,
    body: { ...call.body, response_format: "b64_json" }, timeoutMs: call.timeoutMs,
  })
  const data = isRecord(reply.json) ? asArray(reply.json.data) : []
  const files = data.flatMap((entry): Buffer[] => {
    const b64 = isRecord(entry) ? asString(entry.b64_json) : null
    if (!b64) return []
    if ((b64.length * 3) / 4 > call.maxBytes + 3) throw new StudioFailure("too-large", "The output is larger than Studio stores")
    return [Buffer.from(b64, "base64")]
  })
  if (files.length === 0) throw new StudioFailure("provider-error", "The provider returned no image")
  return files
}

// ---- models ----

/** GET /models (or another listing `path`): the entries of `data` as records (a server that answers a bare array works too). */
export async function listModels(endpoint: AudioEndpoint, query: Record<string, string> = {}, path = "/models"): Promise<Json[]> {
  const search = new URLSearchParams(query).toString()
  const { json } = await providerJson({ fetch: endpoint.fetch, url: joinUrl(endpoint, `${path}${search ? `?${search}` : ""}`), headers: endpoint.headers, key: endpoint.key })
  const list = Array.isArray(json) ? json : isRecord(json) ? asArray(json.data ?? json.models) : []
  return list.filter(isRecord)
}
