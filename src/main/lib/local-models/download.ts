/**
 * Resumable GGUF download from huggingface.co and sha256 verification.
 * The file grows in `<name>.part` and is renamed when complete; a restart
 * continues from the bytes already on disk (HTTP Range). Redirects (to the
 * Hugging Face CDN) are followed by hand and every hop must stay on a
 * Hugging Face host.
 */
import { createHash } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { rename, rm, stat } from "node:fs/promises"
import { join } from "node:path"
import { Readable } from "node:stream"
import { tm } from "../i18n"
import { HF_ORIGIN, isValidModelPath, isValidRepo } from "./catalog"
import { LocalModelError, type ModelFileSpec } from "./types"

export function isAllowedHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return host === "huggingface.co" || host === "hf.co" || host.endsWith(".huggingface.co") || host.endsWith(".hf.co")
}

export function resolveUrl(repo: string, path: string): string {
  if (!isValidRepo(repo) || !isValidModelPath(path)) throw new LocalModelError("invalid-name", tm("localModels.errors.invalidRepo"))
  return `${HF_ORIGIN}/${repo}/resolve/main/${path.split("/").map(encodeURIComponent).join("/")}`
}

/**
 * Студия engines: a file of any model repo at a pinned revision (safetensors, config files, GGUF). Same host rules as
 * `resolveUrl`; the caller pins the content by sha256, so a moved branch fails verification instead of installing.
 */
export function resolveHfUrl(repo: string, path: string, revision = "main"): string {
  const segments = path.split("/")
  const pathOk = typeof path === "string" && segments.length >= 1 && segments.length <= 5 && /\.(gguf|safetensors|ckpt|json|bin|onnx|txt)$/i.test(path)
    && segments.every((part) => /^[A-Za-z0-9][A-Za-z0-9._+-]{0,200}$/.test(part) && !part.includes(".."))
  if (!isValidRepo(repo) || !pathOk || !/^(main|[0-9a-f]{7,40})$/.test(revision)) throw new LocalModelError("invalid-name", tm("localModels.errors.invalidRepo"))
  return `${HF_ORIGIN}/${repo}/resolve/${revision}/${segments.map(encodeURIComponent).join("/")}`
}

/** Speed over a sliding window of recent samples, and the time left. */
export class SpeedMeter {
  readonly #samples: Array<{ t: number; bytes: number }> = []
  constructor(private readonly windowMs = 5000) {}
  push(bytes: number, t: number): void {
    this.#samples.push({ t, bytes })
    while (this.#samples.length > 2 && t - this.#samples[0]!.t > this.windowMs) this.#samples.shift()
  }
  bytesPerSec(): number {
    const first = this.#samples[0]
    const last = this.#samples[this.#samples.length - 1]
    if (!first || !last || last.t <= first.t) return 0
    return Math.max(0, ((last.bytes - first.bytes) * 1000) / (last.t - first.t))
  }
  etaSec(remaining: number): number | null {
    const speed = this.bytesPerSec()
    return speed > 1 ? Math.ceil(remaining / speed) : null
  }
}

type Fetch = typeof fetch

/** The owner's token goes to huggingface.co itself, never to the CDN hosts a download is redirected to. */
const isTokenHost = (hostname: string): boolean => { const host = hostname.toLowerCase(); return host === "huggingface.co" || host === "hf.co" }

async function openStream(url: string, offset: number, doFetch: Fetch, signal?: AbortSignal, authorization?: string): Promise<Response> {
  let current = url
  for (let hop = 0; hop < 6; hop++) {
    const target = new URL(current)
    if (target.protocol !== "https:" || !isAllowedHost(target.hostname)) throw new LocalModelError("bad-host", tm("localModels.errors.badHost"))
    const headers: Record<string, string> = offset > 0 ? { Range: `bytes=${offset}-` } : {}
    if (authorization && isTokenHost(target.hostname)) headers.Authorization = authorization
    const response = await doFetch(target, { redirect: "manual", signal, headers })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location")
      if (!location) throw new LocalModelError("hf-http", tm("localModels.errors.hfHttp", { status: String(response.status) }))
      current = new URL(location, target).toString()
      continue
    }
    return response
  }
  throw new LocalModelError("hf-http", tm("localModels.errors.tooManyRedirects"))
}

const sizeOf = async (path: string): Promise<number> => (await stat(path).catch(() => null))?.size ?? 0

export interface DownloadOptions {
  repo: string
  file: ModelFileSpec
  dir: string
  /** Bytes of this file on disk so far. */
  onBytes: (done: number) => void
  signal?: AbortSignal
  fetch?: Fetch
  attempts?: number
  /** Download from this huggingface.co URL instead of `main` of `repo` (see `resolveHfUrl`); the host rules still apply. */
  url?: string
  /** `Bearer <token>` for a gated or private repo; sent only to huggingface.co (not to the CDN it redirects to). */
  authorization?: string
}

/** Downloads one file (resuming); returns its final path. */
export async function downloadFile(options: DownloadOptions): Promise<string> {
  const { repo, file, dir, onBytes, signal } = options
  const doFetch = options.fetch ?? fetch
  const finalPath = join(dir, file.name)
  const partPath = `${finalPath}.part`
  if ((await sizeOf(finalPath)) === file.size) { onBytes(file.size); return finalPath }
  const url = options.url ?? resolveUrl(repo, file.path)
  const attempts = options.attempts ?? 5
  let lastError: unknown
  for (let attempt = 1; attempt <= attempts; attempt++) {
    signal?.throwIfAborted()
    let offset = await sizeOf(partPath)
    if (offset > file.size) { await rm(partPath, { force: true }); offset = 0 }
    try {
      if (offset < file.size) {
        const response = await openStream(url, offset, doFetch, signal, options.authorization)
        if (response.status === 416) { await rm(partPath, { force: true }); throw new Error("range not satisfiable") }
        if (response.status === 401 || response.status === 403) throw new LocalModelError("hf-auth", tm("localModels.errors.hfHttp", { status: String(response.status) }))
        if (!response.ok || !response.body) throw new LocalModelError("hf-http", tm("localModels.errors.hfHttp", { status: String(response.status) }))
        const resumed = response.status === 206 && offset > 0
        if (!resumed) offset = 0
        let done = offset
        const out = createWriteStream(partPath, { flags: resumed ? "a" : "w" })
        try {
          const body = Readable.fromWeb(response.body as never)
          for await (const chunk of body as AsyncIterable<Buffer>) {
            signal?.throwIfAborted()
            if (!out.write(chunk)) await new Promise<void>((resolve) => out.once("drain", resolve))
            done += chunk.length
            onBytes(done)
          }
        } finally {
          await new Promise<void>((resolve) => out.end(resolve))
        }
      }
      if ((await sizeOf(partPath)) !== file.size) throw new Error("incomplete download")
      await rename(partPath, finalPath)
      onBytes(file.size)
      return finalPath
    } catch (error) {
      if (signal?.aborted) throw error
      if (error instanceof LocalModelError && (error.code === "bad-host" || error.code === "hf-auth")) throw error
      lastError = error
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, Math.min(1000 * attempt, 5000)))
    }
  }
  throw lastError instanceof LocalModelError ? lastError : new LocalModelError("download-failed", tm("localModels.errors.downloadFailed", { name: file.name }))
}

/** sha256 of a file, reporting bytes read. */
export async function sha256File(path: string, onBytes?: (read: number) => void, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256")
  let read = 0
  for await (const chunk of createReadStream(path, { highWaterMark: 4 * 1024 * 1024 }) as AsyncIterable<Buffer>) {
    signal?.throwIfAborted()
    hash.update(chunk)
    read += chunk.length
    onBytes?.(read)
  }
  return hash.digest("hex")
}

/**
 * Checks a finished file against its LFS sha256 (size only when the repo
 * publishes none). A corrupt file is deleted so the next attempt downloads it again.
 */
export async function verifyFile(dir: string, file: ModelFileSpec, onBytes?: (read: number) => void, signal?: AbortSignal): Promise<void> {
  const path = join(dir, file.name)
  if ((await sizeOf(path)) !== file.size) {
    await rm(path, { force: true })
    throw new LocalModelError("verify-failed", tm("localModels.errors.verifyFailed", { name: file.name }))
  }
  if (!file.sha256) return
  const actual = await sha256File(path, onBytes, signal)
  if (actual !== file.sha256) {
    await rm(path, { force: true })
    throw new LocalModelError("verify-failed", tm("localModels.errors.verifyFailed", { name: file.name }))
  }
}
