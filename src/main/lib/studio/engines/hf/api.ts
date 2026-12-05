/**
 * Студия engines, add from Hugging Face: the Hub's HTTP API, read-only. One host (https://huggingface.co), a size cap on every
 * answer, a timeout, redirects followed by hand (to huggingface.co only). The owner's token is sent to huggingface.co itself and
 * nowhere else, and it never appears in an error message or a log line.
 *
 *   GET /api/models/{repo}[/revision/{rev}]?blobs=true     → metadata, the commit sha, `siblings` with sizes and LFS sha256
 *   GET /api/models/{repo}/tree/{sha}/{dir}?recursive=true → a folder's files (LFS sha256 as `lfs.oid`), paged by `Link`
 */
import { HF_ORIGIN, isValidRepo } from "../../../local-models/catalog"
import { StudioFailure } from "../../errors"
import { safeRepoPath } from "./url"

export interface HfFileInfo { path: string; bytes: number; sha256: string | null; lfs: boolean }

export interface HfRepoInfo {
  repo: string
  /** The commit sha. */
  sha: string
  author: string
  private: boolean
  gated: "no" | "auto" | "manual"
  license: string | null
  licenseName: string | null
  pipelineTag: string | null
  library: string | null
  tags: string[]
  /** Every file of the repo (or of the folder, when one was asked for). */
  files: HfFileInfo[]
  truncated: boolean
}

export interface HfApiDeps {
  fetch?: typeof fetch
  /** The owner's Hugging Face token, or null. Read at call time, never kept. */
  token?: () => Promise<string | null>
}

const MAX_BODY_BYTES = 8 * 1024 * 1024
export const MAX_LISTED_FILES = 2000
const TIMEOUT_MS = 20_000
const isHfApiHost = (host: string): boolean => host === "huggingface.co" || host === "www.huggingface.co"

const fail = (code: ConstructorParameters<typeof StudioFailure>[0], message: string): never => { throw new StudioFailure(code, message) }

async function readLimited(response: Response): Promise<string> {
  const length = Number(response.headers.get("content-length"))
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) return fail("too-large", "The answer from Hugging Face is too large")
  if (!response.body) return ""
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) return fail("too-large", "The answer from Hugging Face is too large")
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString("utf8")
}

export interface HfJson { json: unknown; link: string | null }

/** GET a JSON document from huggingface.co. Never throws the token; maps HTTP failures to Studio failures. */
export async function hfGetJson(url: string, deps: HfApiDeps): Promise<HfJson> {
  const doFetch = deps.fetch ?? fetch
  const token = (await deps.token?.().catch(() => null)) ?? null
  let current = new URL(url)
  for (let hop = 0; hop < 4; hop++) {
    if (current.protocol !== "https:" || !isHfApiHost(current.hostname)) return fail("bad-request", "Only huggingface.co is allowed")
    const headers: Record<string, string> = { Accept: "application/json" }
    if (token) headers.Authorization = `Bearer ${token}`
    let response: Response
    try { response = await doFetch(current, { headers, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) }) } catch (error) {
      if (error instanceof StudioFailure) throw error
      return fail("unreachable", "Hugging Face did not answer")
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location")
      if (!location) return fail("provider-error", "Hugging Face sent a redirect without a target")
      current = new URL(location, current)
      continue
    }
    if (response.status === 401) return fail("unauthorized", token ? "Hugging Face did not accept the token for this repository" : "This repository needs a Hugging Face token")
    if (response.status === 403) return fail("unauthorized", "The token has no access to this repository: accept its terms on huggingface.co")
    if (response.status === 404) return fail("bad-request", token ? "The repository or revision was not found" : "The repository or revision was not found (or it is private: add a token)")
    if (response.status === 429) return fail("rate-limited", "Hugging Face is limiting requests: try again in a minute")
    if (!response.ok) return fail("provider-error", `Hugging Face answered ${response.status}`)
    const text = await readLimited(response)
    try { return { json: JSON.parse(text), link: response.headers.get("link") } } catch { return fail("provider-error", "Hugging Face sent an unreadable answer") }
  }
  return fail("provider-error", "Too many redirects from Hugging Face")
}

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {})
const str = (value: unknown): string => (typeof value === "string" ? value : "")
const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0)
const SHA256_RE = /^[0-9a-f]{64}$/

function fileOf(path: string, size: unknown, lfs: unknown): HfFileInfo | null {
  if (!safeRepoPath(path)) return null
  const l = rec(lfs)
  const sha = str(l.sha256 ?? l.oid).toLowerCase()
  const isLfs = Boolean(lfs && typeof lfs === "object")
  return { path, bytes: num(l.size) || num(size), sha256: SHA256_RE.test(sha) ? sha : null, lfs: isLfs }
}

/** `siblings` of the model document (or the tree's file entries) as file infos; a name that is not a safe path is dropped. */
export function filesOfSiblings(siblings: unknown): HfFileInfo[] {
  if (!Array.isArray(siblings)) return []
  const out: HfFileInfo[] = []
  for (const entry of siblings) {
    const row = rec(entry)
    const file = fileOf(str(row.rfilename), row.size, row.lfs)
    if (file) out.push(file)
  }
  return out
}

export function filesOfTree(entries: unknown): HfFileInfo[] {
  if (!Array.isArray(entries)) return []
  const out: HfFileInfo[] = []
  for (const entry of entries) {
    const row = rec(entry)
    if (row.type !== "file") continue
    const file = fileOf(str(row.path), row.size, row.lfs)
    if (file) out.push(file)
  }
  return out
}

function nextLink(link: string | null): string | null {
  const match = link ? /<([^>]+)>\s*;\s*rel="next"/.exec(link) : null
  return match ? match[1]! : null
}

const encodePath = (path: string): string => path.split("/").map(encodeURIComponent).join("/")

export function readInfo(repo: string, doc: unknown): Omit<HfRepoInfo, "files" | "truncated"> {
  const d = rec(doc)
  const card = rec(d.cardData)
  const tags = Array.isArray(d.tags) ? d.tags.filter((tag): tag is string => typeof tag === "string") : []
  const licenseTag = tags.find((tag) => tag.startsWith("license:"))?.slice(8) ?? ""
  const gated = d.gated === "manual" ? "manual" : d.gated === "auto" || d.gated === true ? "auto" : "no"
  const sha = str(d.sha)
  if (!/^[0-9a-f]{40}$/.test(sha)) fail("provider-error", "Hugging Face did not report the commit of this repository")
  return {
    repo, sha, author: str(d.author) || repo.split("/")[0]!, private: d.private === true, gated,
    license: str(card.license) || licenseTag || null, licenseName: str(card.license_name) || null,
    pipelineTag: str(d.pipeline_tag) || str(card.pipeline_tag) || null, library: str(d.library_name) || str(card.library_name) || null, tags,
  }
}

/**
 * Reads one repo at one revision: the metadata, the commit sha it resolves to and the file list with sizes and checksums. A folder
 * (`subdir`) is listed with the tree API at that commit, so a huge multi-model repo (Piper voices) costs one small request.
 */
export async function inspectRepo(input: { repo: string; revision: string | null; subdir: string | null }, deps: HfApiDeps = {}): Promise<HfRepoInfo> {
  if (!isValidRepo(input.repo)) return fail("bad-request", "The repository name is not valid")
  const revision = input.revision ? `/revision/${encodeURIComponent(input.revision)}` : ""
  const info = await hfGetJson(`${HF_ORIGIN}/api/models/${input.repo}${revision}?blobs=true`, deps)
  const header = readInfo(input.repo, info.json)
  if (!input.subdir) {
    const files = filesOfSiblings(rec(info.json).siblings)
    const truncated = files.length > MAX_LISTED_FILES
    return { ...header, files: truncated ? files.slice(0, MAX_LISTED_FILES) : files, truncated }
  }
  const files: HfFileInfo[] = []
  let url: string | null = `${HF_ORIGIN}/api/models/${input.repo}/tree/${header.sha}/${encodePath(input.subdir)}?recursive=true`
  for (let page = 0; url && page < 5 && files.length <= MAX_LISTED_FILES; page++) {
    const answer: HfJson = await hfGetJson(url, deps)
    files.push(...filesOfTree(answer.json))
    url = nextLink(answer.link)
  }
  if (files.length === 0) return fail("bad-request", "That folder has no files in this revision")
  const truncated = files.length > MAX_LISTED_FILES || url !== null
  return { ...header, files: files.slice(0, MAX_LISTED_FILES), truncated }
}

/** A small text/JSON file of a repo at a pinned commit (a Piper `.onnx.json`), capped at `maxBytes`. Resolves like a download does, so the CDN hop stays on Hugging Face hosts. */
export async function readRepoJson(repo: string, revision: string, path: string, deps: HfApiDeps = {}, maxBytes = 256 * 1024): Promise<unknown> {
  const parts = safeRepoPath(path)
  if (!isValidRepo(repo) || !/^[0-9a-f]{40}$/.test(revision) || !parts) return fail("bad-request", "Not a valid file reference")
  const doFetch = deps.fetch ?? fetch
  const token = (await deps.token?.().catch(() => null)) ?? null
  let current = new URL(`${HF_ORIGIN}/${repo}/resolve/${revision}/${parts.map(encodeURIComponent).join("/")}`)
  for (let hop = 0; hop < 5; hop++) {
    const host = current.hostname.toLowerCase()
    const hfHost = host === "huggingface.co" || host === "hf.co" || host.endsWith(".huggingface.co") || host.endsWith(".hf.co")
    if (current.protocol !== "https:" || !hfHost) return fail("bad-request", "Only huggingface.co is allowed")
    const headers: Record<string, string> = {}
    if (token && (host === "huggingface.co" || host === "hf.co")) headers.Authorization = `Bearer ${token}`
    let response: Response
    try { response = await doFetch(current, { headers, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) }) } catch { return fail("unreachable", "Hugging Face did not answer") }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location")
      if (!location) return fail("provider-error", "Hugging Face sent a redirect without a target")
      current = new URL(location, current)
      continue
    }
    if (!response.ok) return fail(response.status === 401 || response.status === 403 ? "unauthorized" : "provider-error", `Hugging Face answered ${response.status} for ${path}`)
    const length = Number(response.headers.get("content-length"))
    if (Number.isFinite(length) && length > maxBytes) return fail("too-large", "The file is too large to read")
    const text = await readLimited(response)
    if (Buffer.byteLength(text) > maxBytes) return fail("too-large", "The file is too large to read")
    try { return JSON.parse(text) } catch { return fail("provider-error", `${path} is not valid JSON`) }
  }
  return fail("provider-error", "Too many redirects from Hugging Face")
}
