/**
 * Студия: one way to call a provider's JSON API. Never follows a redirect (the key is in the headers), bounds the time and the
 * size of the answer, and turns every failure into a `StudioFailure` with the key redacted.
 */
import { asFailure, failureFromHttp, StudioFailure } from "./errors"

/** A generated image can come back as base64 inside the JSON (a 4K PNG is ~10 MB of text); nothing legitimate is bigger. */
export const JSON_BODY_MAX_BYTES = 120 * 1024 * 1024
export const API_TIMEOUT_MS = 30_000
/** A synchronous image request holds the connection while the model works: OpenAI says up to two minutes for complex prompts. */
export const SYNC_IMAGE_TIMEOUT_MS = 4 * 60_000

export type FetchLike = typeof fetch

export interface ProviderRequest {
  fetch: FetchLike
  url: string
  method?: "GET" | "POST" | "PUT"
  headers: Record<string, string>
  /** An object is sent as JSON; FormData as multipart (fetch sets the boundary). */
  body?: unknown
  timeoutMs?: number
  /** The key, for redaction of whatever the provider echoes back. */
  key: string
}

export interface ProviderReply {
  status: number
  json: unknown
  headers: Headers
}

async function readBounded(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return ""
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
  return Buffer.concat(chunks).toString("utf8")
}

/** Send one request. A non-2xx answer throws; a 2xx answer that is not JSON comes back with `json: null`. */
export async function providerJson(request: ProviderRequest): Promise<ProviderReply> {
  const headers: Record<string, string> = { Accept: "application/json", ...request.headers }
  let body: BodyInit | undefined
  if (request.body instanceof FormData) body = request.body
  else if (request.body !== undefined) {
    body = JSON.stringify(request.body)
    headers["Content-Type"] = "application/json"
  }
  try {
    const response = await request.fetch(request.url, {
      method: request.method ?? (body === undefined ? "GET" : "POST"),
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(request.timeoutMs ?? API_TIMEOUT_MS),
    })
    const text = await readBounded(response, JSON_BODY_MAX_BYTES)
    let json: unknown = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      json = null
    }
    if (!response.ok) throw failureFromHttp(response.status, json, text.slice(0, 500), request.key, response.headers.get("retry-after"))
    return { status: response.status, json, headers: response.headers }
  } catch (error) {
    throw asFailure(error, request.key)
  }
}

export type Json = Record<string, unknown>
export const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value)
export const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
export const asString = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null)
/** A finite number from a number or a numeric string (providers send prices both ways). */
export function asNumber(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() ? Number(value) : value
  return typeof n === "number" && Number.isFinite(n) ? n : null
}
