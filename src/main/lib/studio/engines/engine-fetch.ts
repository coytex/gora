/**
 * Студия engines: the one way Gora talks to an engine. It only reaches origins an engine registered (the agent Docker's
 * address and a port Gora allocated, or the attached sidecar), never follows a redirect, sets its own header and body
 * timeouts (a local transcription or image can take many minutes; undici's defaults stop at 5), caps the response and can
 * spill a large answer to a staged file instead of memory.
 *
 * It is built on node:http because a per-request header timeout needs a dispatcher the global fetch does not expose.
 */
import { randomBytes } from "node:crypto"
import { createWriteStream, type WriteStream } from "node:fs"
import { mkdir, rm } from "node:fs/promises"
import http from "node:http"
import { join } from "node:path"
import type { Readable } from "node:stream"
import { StudioFailure, failureFromHttp } from "../errors"

export const ENGINE_RESPONSE_MAX_BYTES = 200 * 1024 * 1024
export const ENGINE_SPILL_BYTES = 10 * 1024 * 1024

export class OriginRegistry {
  readonly #origins = new Set<string>()
  add(baseUrl: string): void { this.#origins.add(new URL(baseUrl).origin) }
  remove(baseUrl: string): void { this.#origins.delete(new URL(baseUrl).origin) }
  has(url: string | URL): boolean { return this.#origins.has(new URL(url).origin) }
  list(): string[] { return [...this.#origins] }
}

export interface EngineRequest {
  url: string
  method?: "GET" | "POST" | "DELETE"
  headers?: Record<string, string>
  /** A string, a Buffer or a stream (with `contentLength`). Objects are not sent: the caller encodes them. */
  body?: string | Buffer | Readable
  contentLength?: number
  /** Until the response headers arrive. */
  headersTimeoutMs?: number
  /** From the headers to the last byte. */
  bodyTimeoutMs?: number
  maxBytes?: number
  /** Answers larger than `thresholdBytes` go to a file in `dir` and come back as `file`. */
  spill?: { dir: string; thresholdBytes?: number }
  signal?: AbortSignal
  /** For redacting a key an engine might echo back. */
  key?: string | null
}

export interface EngineResponse {
  status: number
  headers: http.IncomingHttpHeaders
  /** null when the answer was spilled to `file`. */
  body: Buffer | null
  file: string | null
  bytes: number
}

export type EngineFetch = (request: EngineRequest) => Promise<EngineResponse>

export function createEngineFetch(origins: OriginRegistry): EngineFetch {
  return async (request) => {
    const url = new URL(request.url)
    if (url.protocol !== "http:" || !origins.has(url)) throw new StudioFailure("engine-unavailable", "Not a registered engine address")
    request.signal?.throwIfAborted()
    if (request.spill) await mkdir(request.spill.dir, { recursive: true, mode: 0o750 })
    const maxBytes = request.maxBytes ?? ENGINE_RESPONSE_MAX_BYTES
    const headersTimeout = request.headersTimeoutMs ?? 30_000
    const bodyTimeout = request.bodyTimeoutMs ?? 60_000
    const threshold = request.spill ? Math.min(request.spill.thresholdBytes ?? ENGINE_SPILL_BYTES, maxBytes) : maxBytes

    return new Promise<EngineResponse>((resolve, reject) => {
      let settled = false
      let spillPath: string | null = null
      let spillStream: WriteStream | null = null
      let headerTimer: NodeJS.Timeout | null = null
      let bodyTimer: NodeJS.Timeout | null = null
      const headers: Record<string, string> = { Accept: "*/*", ...request.headers }
      if (request.contentLength !== undefined) headers["Content-Length"] = String(request.contentLength)
      else if (typeof request.body === "string") headers["Content-Length"] = String(Buffer.byteLength(request.body))
      else if (Buffer.isBuffer(request.body)) headers["Content-Length"] = String(request.body.length)

      const finish = (error: unknown, value?: EngineResponse) => {
        if (settled) return
        settled = true
        if (headerTimer) clearTimeout(headerTimer)
        if (bodyTimer) clearTimeout(bodyTimer)
        request.signal?.removeEventListener("abort", onAbort)
        if (error) {
          req.destroy()
          if (spillStream) spillStream.destroy()
          if (spillPath) void rm(spillPath, { force: true })
          reject(error)
        } else resolve(value!)
      }
      const onAbort = () => finish(request.signal?.reason instanceof Error ? request.signal.reason : new StudioFailure("canceled", null))

      const req = http.request({ protocol: url.protocol, hostname: url.hostname, port: url.port, path: url.pathname + url.search, method: request.method ?? (request.body === undefined ? "GET" : "POST"), headers, agent: false }, (res) => {
        if (headerTimer) clearTimeout(headerTimer)
        const status = res.statusCode ?? 0
        // A redirect would send the key somewhere else: refuse, whatever the status.
        if (status >= 300 && status < 400) { res.resume(); finish(new StudioFailure("provider-error", "The engine answered with a redirect")); return }
        const chunks: Buffer[] = []
        let bytes = 0
        const declared = Number(res.headers["content-length"])
        if (Number.isFinite(declared) && declared > maxBytes) { res.resume(); finish(new StudioFailure("too-large", "The engine's answer is too large")); return }
        bodyTimer = setTimeout(() => finish(new StudioFailure("timeout", "The engine did not finish in time")), bodyTimeout)
        const fail = (error: unknown) => finish(error)
        res.on("error", fail)
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length
          if (bytes > maxBytes) { finish(new StudioFailure("too-large", "The engine's answer is too large")); return }
          if (spillStream) { spillStream.write(chunk); return }
          chunks.push(chunk)
          if (request.spill && status < 300 && bytes > threshold) {
            spillPath = join(request.spill.dir, `${Date.now().toString(36)}-${randomBytes(6).toString("hex")}.bin`)
            spillStream = createWriteStream(spillPath)
            spillStream.on("error", fail)
            for (const held of chunks.splice(0)) spillStream.write(held)
          }
        })
        res.on("end", () => {
          if (status >= 400) {
            const text = Buffer.concat(chunks).toString("utf8").slice(0, 1000)
            let json: unknown = null
            try { json = text ? JSON.parse(text) : null } catch { json = null }
            finish(failureFromHttp(status, json, text, request.key ?? undefined, res.headers["retry-after"] as string | undefined))
            return
          }
          if (spillStream) {
            const stream = spillStream
            const path = spillPath
            stream.end(() => finish(null, { status, headers: res.headers, body: null, file: path, bytes }))
            return
          }
          finish(null, { status, headers: res.headers, body: Buffer.concat(chunks), file: null, bytes })
        })
      })
      req.on("error", (error) => finish(error))
      headerTimer = setTimeout(() => finish(new StudioFailure("timeout", "The engine did not answer in time")), headersTimeout)
      request.signal?.addEventListener("abort", onAbort, { once: true })
      const body = request.body
      if (body === undefined) req.end()
      else if (typeof body === "string" || Buffer.isBuffer(body)) req.end(body)
      else {
        body.on("error", (error) => finish(error))
        body.pipe(req)
      }
    })
  }
}

/** JSON in, JSON out, with the engine's bearer key. */
export async function engineJson(fetch: EngineFetch, request: Omit<EngineRequest, "body" | "headers"> & { body?: unknown; apiKey?: string | null; headers?: Record<string, string> }): Promise<{ status: number; json: unknown }> {
  const { body, apiKey, ...rest } = request
  const headers: Record<string, string> = { Accept: "application/json", ...rest.headers }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  let encoded: string | undefined
  if (body !== undefined) { encoded = JSON.stringify(body); headers["Content-Type"] = "application/json" }
  const response = await fetch({ ...rest, headers, key: apiKey ?? null, ...(encoded === undefined ? {} : { body: encoded }) })
  let json: unknown = null
  try { json = response.body && response.body.length ? JSON.parse(response.body.toString("utf8")) : null } catch { json = null }
  return { status: response.status, json }
}
