/**
 * The Figma REST client behind `FigmaSource` (src/shared/design-canvas/figma-source.ts). The owner's personal access token goes in the
 * `X-Figma-Token` header of requests to api.figma.com and nowhere else: not into a URL, a log line, an error message or a result.
 * Big files are read in pieces (the outline first, then frames in chunks of `/nodes`), with backoff on 429 and 5xx and a smaller chunk
 * on 413. Image downloads go to the signed S3 URLs Figma returns, without the token. The network is `fetchImpl`, so tests use a fake server.
 */
import type { GetFileResponse } from "@figma/rest-api-spec"
import { outlineOf, type FileOutline } from "../../../shared/design-canvas/figma-outline"
import type { FigmaFileRef, FigmaNodesAsFile, FigmaSource, FigmaVariablesMeta } from "../../../shared/design-canvas/figma-source"

type FNode = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
export type FigmaErrorCode = "auth" | "forbidden" | "notfound" | "ratelimit" | "toolarge" | "network" | "other"
export class FigmaRestError extends Error {
  constructor(readonly code: FigmaErrorCode, message: string, readonly status = 0) { super(message) }
}

export interface FigmaProgress { phase: "outline" | "frames" | "images" | "renders"; done: number; total: number }
export interface FigmaRestOptions {
  token: string
  fetchImpl?: typeof fetch
  /** `https://api.figma.com`; only that or a loopback address is accepted (a test server). */
  baseUrl?: string
  sleep?: (ms: number) => Promise<void>
  maxRetries?: number
  /** Frames per `/nodes` request; halves on 413. */
  chunk?: number
  signal?: AbortSignal
  onProgress?: (p: FigmaProgress) => void
}

const API = "https://api.figma.com"
const BOARD = new Set(["FRAME", "COMPONENT", "COMPONENT_SET", "INSTANCE"])
const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
export const MAX_DOWNLOAD_BYTES = 40 * 1024 * 1024

function checkBase(base: string): string {
  let u: URL
  try { u = new URL(base) } catch { throw new Error("bad Figma base URL") }
  const loop = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]"
  if (!(u.origin === API || (loop && u.protocol === "http:"))) throw new Error("the Figma token is only sent to api.figma.com")
  return u.origin
}

const statusCode = (s: number): FigmaErrorCode => (s === 401 ? "auth" : s === 403 ? "forbidden" : s === 404 ? "notfound" : s === 429 ? "ratelimit" : s === 413 ? "toolarge" : "other")

export class FigmaRestClient implements FigmaSource {
  private readonly base: string
  private readonly f: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private readonly retries: number
  private chunk: number
  constructor(private readonly o: FigmaRestOptions) {
    if (!o.token || /\s/.test(o.token)) throw new FigmaRestError("auth", "The Figma token is empty")
    this.base = checkBase(o.baseUrl ?? API)
    this.f = o.fetchImpl ?? fetch
    this.sleep = o.sleep ?? realSleep
    this.retries = o.maxRetries ?? 5
    this.chunk = Math.max(1, o.chunk ?? 8)
  }

  /** One JSON request with backoff. The error never carries the token or the URL's query. */
  private async json<T>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T> {
    const u = new URL(this.base + path)
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") u.searchParams.set(k, String(v))
    let last: FigmaRestError | null = null
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      if (this.o.signal?.aborted) throw new FigmaRestError("other", "cancelled")
      let res: Response
      try {
        res = await this.f(u.toString(), { headers: { "X-Figma-Token": this.o.token, accept: "application/json" }, signal: this.o.signal })
      } catch {
        last = new FigmaRestError("network", "Figma is not reachable")
        await this.sleep(Math.min(8000, 500 * 2 ** attempt))
        continue
      }
      if (res.status === 429 || res.status >= 500) {
        const ra = Number(res.headers.get("retry-after"))
        last = new FigmaRestError(res.status === 429 ? "ratelimit" : "other", res.status === 429 ? "Figma asks to slow down (429)" : `Figma answered ${res.status}`, res.status)
        if (attempt < this.retries) await this.sleep(Number.isFinite(ra) && ra > 0 ? Math.min(60_000, ra * 1000) : Math.min(30_000, 1000 * 2 ** attempt))
        continue
      }
      if (!res.ok) {
        const text = await res.text().catch(() => "")
        const tooLarge = res.status === 413 || (res.status === 400 && /too (large|big)|timed? ?out/i.test(text))
        throw new FigmaRestError(tooLarge ? "toolarge" : statusCode(res.status), tooLarge ? "The answer is too large for one request" : `Figma answered ${res.status}`, res.status)
      }
      try { return (await res.json()) as T } catch { throw new FigmaRestError("other", "Figma sent something that is not JSON") }
    }
    throw last ?? new FigmaRestError("other", "Figma did not answer")
  }

  /** `GET /v1/me`: whether the token works. */
  async me(): Promise<{ handle: string }> {
    const r = await this.json<{ handle?: string }>("/v1/me")
    return { handle: String(r.handle ?? "") }
  }

  private async shallow(fileKey: string, version?: string): Promise<FNode> {
    this.o.onProgress?.({ phase: "outline", done: 0, total: 1 })
    const r = await this.json<FNode>(`/v1/files/${encodeURIComponent(fileKey)}`, { depth: 3, version })
    this.o.onProgress?.({ phase: "outline", done: 1, total: 1 })
    return r
  }

  /** Pages and top-level frames (sections opened), cheap: for the picker. */
  async outline(fileKey: string): Promise<FileOutline & { version: string }> {
    const r = await this.shallow(fileKey)
    return { ...outlineOf({ name: r.name, document: r.document }), version: String(r.version ?? "") }
  }

  async getFile(ref: FigmaFileRef, options: { version?: string } = {}): Promise<GetFileResponse | FigmaNodesAsFile> {
    const key = encodeURIComponent(ref.fileKey)
    const top = await this.shallow(ref.fileKey, options.version)
    const want = ref.nodeIds.length ? new Set(ref.nodeIds) : null
    // the frames to fetch, in file order
    const ids: string[] = []
    const consider = (n: FNode): void => {
      if (!n || typeof n !== "object") return
      if (n.type === "SECTION") { for (const c of Array.isArray(n.children) ? n.children : []) consider(c); return }
      if (BOARD.has(String(n.type)) && (!want || want.has(String(n.id)))) ids.push(String(n.id))
    }
    for (const page of top.document?.children ?? []) for (const n of page.children ?? []) consider(n)
    const got = new Map<string, FNode>()
    const components: Record<string, FNode> = { ...(top.components ?? {}) }
    const componentSets: Record<string, FNode> = { ...(top.componentSets ?? {}) }
    const styles: Record<string, FNode> = { ...(top.styles ?? {}) }
    const skipped: string[] = []
    let done = 0
    const total = ids.length
    this.o.onProgress?.({ phase: "frames", done: 0, total })
    const queue = [...ids]
    while (queue.length) {
      const part = queue.splice(0, this.chunk)
      try {
        const r = await this.json<{ nodes: Record<string, { document: FNode; components?: Record<string, FNode>; componentSets?: Record<string, FNode>; styles?: Record<string, FNode> } | null> }>(`/v1/files/${key}/nodes`, { ids: part.join(","), geometry: "paths", version: options.version })
        for (const id of part) {
          const n = r.nodes?.[id]
          if (n?.document) { got.set(id, n.document); Object.assign(components, n.components); Object.assign(componentSets, n.componentSets); Object.assign(styles, n.styles) } else skipped.push(id)
        }
        done += part.length
        this.o.onProgress?.({ phase: "frames", done, total })
      } catch (e) {
        if (e instanceof FigmaRestError && e.code === "toolarge") {
          if (part.length > 1) { this.chunk = Math.max(1, Math.floor(part.length / 2)); queue.unshift(...part); continue }
          skipped.push(part[0]!) // a single frame the API will not give in one piece
          done++
          continue
        }
        throw e
      }
    }
    // rebuild the file tree: pages and sections as in the outline, the frames as fetched
    const rebuild = (n: FNode): FNode | null => {
      if (n.type === "SECTION") return { ...n, children: (n.children ?? []).map(rebuild).filter(Boolean) }
      return BOARD.has(String(n.type)) ? (got.get(String(n.id)) ?? null) : null
    }
    const document = { ...top.document, children: (top.document?.children ?? []).map((page: FNode) => ({ ...page, children: (page.children ?? []).map(rebuild).filter(Boolean) })) }
    const result = { name: top.name, version: top.version, document, components, componentSets, styles, ...(skipped.length ? { skipped } : {}) }
    return result as unknown as GetFileResponse
  }

  async getImageFills(fileKey: string): Promise<Record<string, string>> {
    const r = await this.json<{ meta?: { images?: Record<string, string> } }>(`/v1/files/${encodeURIComponent(fileKey)}/images`)
    return r.meta?.images ?? {}
  }

  async getVariables(fileKey: string): Promise<FigmaVariablesMeta | null> {
    try {
      const r = await this.json<{ meta?: FigmaVariablesMeta }>(`/v1/files/${encodeURIComponent(fileKey)}/variables/local`)
      return r.meta?.variables && Object.keys(r.meta.variables).length ? r.meta : null
    } catch (e) {
      if (e instanceof FigmaRestError && (e.code === "forbidden" || e.code === "notfound" || e.code === "auth")) return null // not Enterprise
      throw e
    }
  }

  async getRenders(fileKey: string, nodeIds: string[], scale: number): Promise<Record<string, string | null>> {
    const out: Record<string, string | null> = {}
    const size = 20
    for (let i = 0; i < nodeIds.length; i += size) {
      const part = nodeIds.slice(i, i + size)
      const r = await this.json<{ images?: Record<string, string | null> }>(`/v1/images/${encodeURIComponent(fileKey)}`, { ids: part.join(","), scale, format: "png" })
      Object.assign(out, r.images)
      this.o.onProgress?.({ phase: "renders", done: Math.min(nodeIds.length, i + size), total: nodeIds.length })
    }
    return out
  }

  /** A signed image URL's bytes (no token sent: the URL is not Figma's API). */
  async download(url: string, maxBytes = MAX_DOWNLOAD_BYTES): Promise<{ bytes: Uint8Array; type: string } | null> {
    const check = (raw: string, base?: string): URL | null => {
      let x: URL
      try { x = new URL(raw, base) } catch { return null }
      const loop = x.hostname === "127.0.0.1" || x.hostname === "localhost"
      return x.protocol === "https:" || (loop && x.protocol === "http:") ? x : null
    }
    const first = check(url)
    if (!first) return null
    let u: URL = first
    let hops = 0
    for (let attempt = 0; attempt <= 2; attempt++) {
      try {
        const res: Response = await this.f(u.toString(), { signal: this.o.signal, redirect: "manual" })
        if (res.status >= 300 && res.status < 400) {
          // Each hop is checked like the first URL: a signed link may not bounce to an internal address.
          const next: URL | null = hops++ < 3 ? check(res.headers.get("location") ?? "", u.toString()) : null
          if (!next || (next.hostname === "127.0.0.1" || next.hostname === "localhost") !== (u.hostname === "127.0.0.1" || u.hostname === "localhost")) return null
          u = next; attempt--; continue
        }
        if (res.status === 429 || res.status >= 500) { await this.sleep(500 * 2 ** attempt); continue }
        if (!res.ok) return null
        const len = Number(res.headers.get("content-length"))
        if (Number.isFinite(len) && len > maxBytes) return null
        const buf = new Uint8Array(await res.arrayBuffer())
        if (buf.length > maxBytes) return null
        return { bytes: buf, type: res.headers.get("content-type") ?? "" }
      } catch { await this.sleep(300 * 2 ** attempt) }
    }
    return null
  }
}
