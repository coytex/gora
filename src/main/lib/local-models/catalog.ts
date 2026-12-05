/**
 * The model catalog: Hugging Face search for GGUF repos, a repo's quant files
 * (with sizes and LFS sha256) and the curated «Рекомендуем» list. Only
 * huggingface.co is ever asked; names are validated before they reach a URL
 * or a path.
 */
import { basename } from "node:path"
import { tm } from "../i18n"
import { bitsPerWeight, paramHintsFor, parseParamsFromName } from "./estimates"
import { LocalModelError, type ModelFileSpec } from "./types"

export const HF_ORIGIN = "https://huggingface.co"

const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,200}$/

export function isValidRepo(repo: unknown): repo is string {
  return typeof repo === "string" && REPO_RE.test(repo) && !repo.includes("..")
}

/** A path inside a repo: up to three plain segments, ending in .gguf (no «..», no leading dot). */
export function isValidModelPath(path: unknown): path is string {
  if (typeof path !== "string" || !/\.gguf$/i.test(path)) return false
  const parts = path.split("/")
  return parts.length >= 1 && parts.length <= 3 && parts.every((part) => SEGMENT_RE.test(part) && part !== "." && !part.includes(".."))
}

export function assertRepo(repo: unknown): asserts repo is string {
  if (!isValidRepo(repo)) throw new LocalModelError("invalid-repo", tm("localModels.errors.invalidRepo"))
}

export interface QuantOption {
  quant: string
  files: ModelFileSpec[]
  sizeBytes: number
  split: boolean
}

export interface RepoDetail {
  repo: string
  options: QuantOption[]
  totalParamsB: number | null
  activeParamsB: number | null
  /** The model's own maximum context (GGUF metadata), when known. */
  contextLength: number | null
  architecture: string | null
}

export interface SearchHit {
  repo: string
  downloads: number
  likes: number
  totalParamsB: number | null
  activeParamsB: number | null
}

type Fetch = typeof fetch
export interface CatalogDeps {
  fetch?: Fetch
  signal?: AbortSignal
}

async function hfJson(path: string, deps: CatalogDeps): Promise<unknown> {
  const url = new URL(path, HF_ORIGIN)
  if (url.origin !== HF_ORIGIN) throw new LocalModelError("bad-host", tm("localModels.errors.badHost"))
  const response = await (deps.fetch ?? fetch)(url, { headers: { Accept: "application/json" }, signal: deps.signal ?? AbortSignal.timeout(20_000) })
  if (!response.ok) throw new LocalModelError("hf-http", tm("localModels.errors.hfHttp", { status: String(response.status) }))
  return response.json()
}

/** `GET /api/models?search=…&filter=gguf&sort=downloads`. */
export function parseSearch(json: unknown): SearchHit[] {
  if (!Array.isArray(json)) return []
  const hits: SearchHit[] = []
  for (const row of json as Array<Record<string, unknown>>) {
    const id = row.id ?? row.modelId
    if (!isValidRepo(id)) continue
    const hints = parseParamsFromName(id.split("/")[1]!)
    hits.push({ repo: id, downloads: Number(row.downloads) || 0, likes: Number(row.likes) || 0, totalParamsB: hints.totalB, activeParamsB: hints.activeB })
  }
  return hits
}

export async function searchModels(query: string, deps: CatalogDeps = {}, limit = 20): Promise<SearchHit[]> {
  const q = query.trim().slice(0, 100)
  if (!q) return []
  const params = new URLSearchParams({ search: q, filter: "gguf", sort: "downloads", direction: "-1", limit: String(Math.min(Math.max(limit, 1), 50)) })
  return parseSearch(await hfJson(`/api/models?${params}`, deps))
}

const QUANT_RE = /(?:^|[-_.])((?:UD-)?(?:I?Q\d(?:_[A-Z0-9]+)*|BF16|F16|F32|MXFP4))(?=[-_.]|$)/i
const SPLIT_RE = /-(\d{5})-of-(\d{5})\.gguf$/i

export function quantOfFile(fileName: string): string {
  const match = QUANT_RE.exec(fileName.replace(/\.gguf$/i, "").replace(SPLIT_RE, ""))
  return (match?.[1] ?? basename(fileName).replace(/\.gguf$/i, "")).toUpperCase()
}

/** The bits-per-weight key of a label such as «UD-Q4_K_XL». */
export function quantBaseLabel(quant: string): string {
  return quant.replace(/^UD-/i, "")
}

/**
 * The tree of a repo (`/api/models/{repo}/tree/main?recursive=true`) as quant
 * options: one per quantization, split files grouped (parts must all be there),
 * multimodal projector files left out.
 */
export function parseTree(json: unknown): QuantOption[] {
  if (!Array.isArray(json)) return []
  const groups = new Map<string, Array<{ file: ModelFileSpec; part: number; of: number }>>()
  for (const row of json as Array<Record<string, unknown>>) {
    if (row.type !== "file" || !isValidModelPath(row.path)) continue
    const path = row.path
    const name = basename(path)
    if (/mmproj/i.test(name)) continue
    const size = Number((row.lfs as { size?: number } | undefined)?.size ?? row.size)
    if (!Number.isFinite(size) || size <= 0) continue
    const oid = (row.lfs as { oid?: string } | undefined)?.oid
    const sha256 = typeof oid === "string" && /^[a-f0-9]{64}$/i.test(oid) ? oid.toLowerCase() : null
    const split = SPLIT_RE.exec(name)
    const quant = quantOfFile(name)
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""
    const key = `${dir}\u0000${quant}\u0000${split ? name.replace(SPLIT_RE, "") : name}`
    const list = groups.get(key) ?? []
    list.push({ file: { path, name, size, sha256 }, part: split ? Number(split[1]) : 1, of: split ? Number(split[2]) : 1 })
    groups.set(key, list)
  }
  const options: QuantOption[] = []
  for (const [key, parts] of groups) {
    const of = parts[0]!.of
    parts.sort((a, b) => a.part - b.part)
    if (parts.length !== of || parts.some((p, i) => p.part !== i + 1)) continue
    options.push({ quant: key.split("\u0000")[1]!, files: parts.map((p) => p.file), sizeBytes: parts.reduce((sum, p) => sum + p.file.size, 0), split: of > 1 })
  }
  // Two files with the same quant label in different folders stay distinct options.
  return options.sort((a, b) => a.sizeBytes - b.sizeBytes)
}

/** Order of preference for the quant offered first: a good quality/size balance on CPU. */
const DEFAULT_QUANT_ORDER = ["Q4_K_M", "UD-Q4_K_XL", "Q4_K_XL", "Q4_K_S", "MXFP4", "Q4_0", "IQ4_XS", "Q5_K_M", "Q3_K_M", "Q8_0"]

export function pickDefaultQuant(options: QuantOption[]): QuantOption | null {
  for (const wanted of DEFAULT_QUANT_ORDER) {
    const hit = options.find((option) => option.quant === wanted && !option.split)
    if (hit) return hit
  }
  return options.find((option) => bitsPerWeight(quantBaseLabel(option.quant)) !== null && !option.split) ?? options[0] ?? null
}

export async function getRepoDetail(repo: string, deps: CatalogDeps = {}, hints: { activeParamsB?: number | null; totalParamsB?: number | null } = {}): Promise<RepoDetail> {
  assertRepo(repo)
  const [tree, info] = await Promise.all([
    hfJson(`/api/models/${repo}/tree/main?recursive=true`, deps),
    hfJson(`/api/models/${repo}`, deps).catch(() => null) as Promise<Record<string, unknown> | null>,
  ])
  const options = parseTree(tree)
  const gguf = (info?.gguf ?? null) as { total?: number; context_length?: number; architecture?: string } | null
  const first = pickDefaultQuant(options) ?? options[0]
  const fromName = first
    ? paramHintsFor({ repo, fileName: first.files[0]!.name, quant: quantBaseLabel(first.quant), fileBytes: first.sizeBytes, activeB: hints.activeParamsB ?? null, totalB: hints.totalParamsB ?? (gguf?.total ? gguf.total / 1e9 : null) })
    : { totalB: gguf?.total ? gguf.total / 1e9 : null, activeB: hints.activeParamsB ?? null }
  return {
    repo,
    options,
    totalParamsB: fromName.totalB,
    activeParamsB: fromName.activeB,
    contextLength: typeof gguf?.context_length === "number" ? gguf.context_length : null,
    architecture: typeof gguf?.architecture === "string" ? gguf.architecture : null,
  }
}

/** A short display name for a repo: «Qwen3 Coder 30B A3B Instruct». */
export function displayNameFor(repo: string): string {
  return (repo.split("/")[1] ?? repo).replace(/[-_]?GGUF$/i, "").replace(/[-_]+/g, " ").trim()
}

/** Curated, fast CPU-friendly mixture-of-experts models (about 3 B active parameters). Every repo is checked to exist on Hugging Face. */
export interface RecommendedModel {
  id: string
  repo: string
  kind: "coder" | "chat"
  totalParamsB: number
  activeParamsB: number
}

export const RECOMMENDED_MODELS: readonly RecommendedModel[] = [
  { id: "qwen3-coder-30b", repo: "unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF", kind: "coder", totalParamsB: 30.5, activeParamsB: 3.3 },
  { id: "qwen3-30b-instruct", repo: "unsloth/Qwen3-30B-A3B-Instruct-2507-GGUF", kind: "chat", totalParamsB: 30.5, activeParamsB: 3.3 },
  { id: "gpt-oss-20b", repo: "unsloth/gpt-oss-20b-GGUF", kind: "chat", totalParamsB: 20.9, activeParamsB: 3.6 },
  { id: "glm-4-7-flash", repo: "unsloth/GLM-4.7-Flash-GGUF", kind: "coder", totalParamsB: 29.9, activeParamsB: 3 },
  { id: "qwen3-5-35b", repo: "unsloth/Qwen3.5-35B-A3B-GGUF", kind: "chat", totalParamsB: 34.7, activeParamsB: 3 },
  { id: "lfm2-8b", repo: "LiquidAI/LFM2-8B-A1B-GGUF", kind: "chat", totalParamsB: 8.3, activeParamsB: 1.5 },
]
