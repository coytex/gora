/**
 * Студия, custom providers: running an http-recipe. Sends one templated request (JSON or multipart), reads the answer as JSON or
 * bytes with a size cap, and extracts files or a transcript with the spec's JSONPaths. Nothing here evaluates anything from the
 * spec: paths are walked over plain data and templates only substitute values.
 */
import { openAsBlob } from "node:fs"
import type { StudioTranscript, StudioTranscriptSegment } from "../../../../../shared/studio"
import { STUDIO_CUSTOM_LIMITS, type StudioCustomRecipe, type StudioCustomRequest } from "../../../../../shared/studio-custom-providers"
import { firstJsonPath, queryJsonPath } from "../../../../../shared/studio-jsonpath"
import { cleanProviderText, failureFromHttp, StudioFailure } from "../../errors"
import { asNumber, asString, JSON_BODY_MAX_BYTES, type FetchLike } from "../../http"
import type { StudioInputAudio, StudioOutputFile } from "../types"
import { buildUrl, renderJson, renderPath, renderQuery, renderValue, type FileVar, type TemplateVars } from "./template"

/** The audio file part of a multipart request, as it was prepared. */
export interface FilePart { blob: Blob; name: string }

export interface SendOptions {
  fetch: FetchLike
  baseUrl: string
  key: string
  signal?: AbortSignal | undefined
  timeoutMs: number
  /** "bytes": the answer body is the file. */
  expect: "json" | "bytes"
  maxBytes: number
  errorPath?: string | undefined
  /** The audio or image a multipart request carries. */
  files?: { input_audio?: StudioInputAudio | undefined; input_image?: FileVar | undefined }
}

export interface Answer { status: number; json: unknown; bytes: Buffer | null; contentType: string | null }

async function readCapped(response: Response, maxBytes: number): Promise<Buffer> {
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

const EXTENSIONS: Record<string, string> = { "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/flac": "flac", "audio/webm": "webm", "video/mp4": "mp4", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }

async function fileBlob(audio: StudioInputAudio): Promise<Blob> {
  return typeof openAsBlob === "function" ? openAsBlob(audio.path, { type: audio.mime }) : new Blob([new Uint8Array(await (await import("node:fs/promises")).readFile(audio.path))], { type: audio.mime })
}

/** Send one templated request and read its answer. Any failure is a StudioFailure with the key redacted. */
export async function sendRequest(request: StudioCustomRequest, vars: TemplateVars, options: SendOptions): Promise<Answer> {
  const url = buildUrl(options.baseUrl, renderPath(request.path, vars), renderQuery(request.query, vars), STUDIO_CUSTOM_LIMITS.urlBuiltMax)
  const headers = new Headers({ Accept: options.expect === "bytes" ? "*/*" : "application/json", ...(request.headers ?? {}) })
  let body: BodyInit | undefined
  if (request.body?.type === "json") {
    const text = JSON.stringify(renderJson(request.body.json, vars))
    if (text.length > 80 * 1024 * 1024) throw new StudioFailure("input-too-long", "The request is too large")
    body = text
    headers.set("Content-Type", "application/json")
  } else if (request.body?.type === "multipart") {
    const form = new FormData()
    for (const [name, template] of Object.entries(request.body.fields)) {
      const value = renderValue(template, vars)
      if (value === undefined || Array.isArray(value)) continue
      form.append(name, String(value))
    }
    const part = request.body.file
    if (part) {
      if (part.from === "input_audio") {
        const audio = options.files?.input_audio
        if (!audio) throw new StudioFailure("bad-request", "There is no audio to send")
        form.append(part.field, await fileBlob(audio), part.filename ?? `audio.${EXTENSIONS[audio.mime] ?? "mp3"}`)
      } else {
        const image = options.files?.input_image
        if (image) form.append(part.field, new Blob([new Uint8Array(image.bytes)], { type: image.mime }), part.filename ?? `image.${EXTENSIONS[image.mime] ?? "png"}`)
      }
    }
    body = form
  }
  const timeout = AbortSignal.timeout(options.timeoutMs)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  try {
    const response = await options.fetch(url.toString(), { method: request.method, headers, ...(body !== undefined ? { body } : {}), signal })
    if (!response.ok) {
      const text = (await readCapped(response, 64 * 1024).catch(() => Buffer.alloc(0))).toString("utf8")
      let json: unknown = null
      try { json = text ? JSON.parse(text) : null } catch { json = null }
      const provided = options.errorPath ? asString(firstJsonPath(json, options.errorPath)) : null
      throw failureFromHttp(response.status, provided ? { message: provided } : json, text.slice(0, 500), options.key, response.headers.get("retry-after"))
    }
    const contentType = response.headers.get("content-type")
    if (options.expect === "bytes") {
      if (contentType && /json|text\//i.test(contentType)) throw new StudioFailure("provider-error", "The provider did not return a file")
      const bytes = await readCapped(response, options.maxBytes)
      if (bytes.length === 0) throw new StudioFailure("provider-error", "The provider returned no file")
      return { status: response.status, json: null, bytes, contentType }
    }
    const text = (await readCapped(response, JSON_BODY_MAX_BYTES)).toString("utf8")
    let json: unknown = null
    try { json = text ? JSON.parse(text) : null } catch { json = null }
    return { status: response.status, json, bytes: null, contentType }
  } catch (error) {
    if (options.signal?.aborted) throw new StudioFailure("canceled", null)
    throw error
  }
}

// ---- reading answers ----

const stripDataUrl = (value: string): string => value.replace(/^data:[^,]*;base64,/i, "").replace(/\s+/g, "")

/** The files an answer names: URLs to download and base64 data, at most `filesMax`. */
export function extractFiles(json: unknown, result: StudioCustomRecipe["result"], maxBytes: number): StudioOutputFile[] {
  const files: StudioOutputFile[] = []
  const strings = (path: string): string[] => queryJsonPath(json, path).flatMap((value) => (Array.isArray(value) ? value : [value])).flatMap((value) => (typeof value === "string" && value.trim() ? [value.trim()] : []))
  if (result.urlsPath) for (const url of strings(result.urlsPath)) files.push({ kind: "url", url })
  if (result.base64Path) {
    for (const data of strings(result.base64Path)) {
      const b64 = stripDataUrl(data)
      if ((b64.length * 3) / 4 > maxBytes + 3) throw new StudioFailure("too-large", "The output is larger than Studio stores")
      const bytes = Buffer.from(b64, "base64")
      if (bytes.length > 0) files.push({ kind: "bytes", bytes })
    }
  }
  const seen = new Set<string>()
  return files.filter((file) => {
    if (file.kind !== "url") return true
    if (seen.has(file.url)) return false
    seen.add(file.url)
    return true
  }).slice(0, STUDIO_CUSTOM_LIMITS.filesMax)
}

const number = (json: unknown, path: string | undefined): number | null => (path ? asNumber(firstJsonPath(json, path)) : null)

/** A transcription answer as a transcript; times are moved to their place in the whole recording by `offsetSec`. */
export function extractTranscript(json: unknown, spec: NonNullable<StudioCustomRecipe["result"]["transcript"]>, offsetSec: number): StudioTranscript {
  const text = firstJsonPath(json, spec.textPath)
  const segments: StudioTranscriptSegment[] = []
  const shift = (value: number | null): number | null => (value === null ? null : Math.round((value + offsetSec) * 1000) / 1000)
  if (spec.segments) {
    for (const item of queryJsonPath(json, spec.segments.itemsPath)) {
      const segText = asString(firstJsonPath(item, spec.segments.textPath))?.trim()
      const start = shift(number(item, spec.segments.startPath))
      const end = shift(number(item, spec.segments.endPath))
      if (!segText || start === null) continue
      segments.push({ start, end: end ?? start, text: segText, speaker: spec.segments.speakerPath ? asString(firstJsonPath(item, spec.segments.speakerPath)) : null })
    }
  }
  const joined = typeof text === "string" ? text : segments.map((segment) => segment.text).join(" ")
  if (typeof text !== "string" && segments.length === 0) throw new StudioFailure("provider-error", "The provider returned no transcript")
  const language = spec.languagePath ? asString(firstJsonPath(json, spec.languagePath)) : null
  return { language: language ? language.trim() : null, durationSec: number(json, spec.durationPath), text: joined.trim(), segments, words: null, truncated: false }
}

/** Saved values from the submit answer (strings, numbers and booleans only; capped). */
export function extractRef(json: unknown, ref: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, path] of Object.entries(ref)) {
    const value = firstJsonPath(json, path)
    const text = typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : ""
    if (!text || text.length > STUDIO_CUSTOM_LIMITS.refValueMax) throw new StudioFailure("provider-error", `The provider's answer has no usable "${name}"`)
    out[name] = text
  }
  return out
}

/** A failed job's own message, if the answer has one. */
export function failedMessage(json: unknown, path: string | undefined, key: string): string | null {
  const message = path ? asString(firstJsonPath(json, path)) : null
  return message ? cleanProviderText(message, key) : null
}
