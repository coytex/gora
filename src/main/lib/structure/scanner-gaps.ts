/**
 * Scanner-gap tracker: the items an AI agent reported (`report_code_items`) that the static scanner did not
 * find. They are grouped by the shape of their source line (the «pattern signature») into a bug list for the
 * scanner; a later scan that finds the item closes its example. Stored in kv `structure.scannerGaps.v1`.
 *
 * The same store holds what a vendor server receives from customer installs (`byInstall`, remote examples).
 * Everything here is synchronous: one read-modify-write of one kv value per call.
 */
import { createHash } from "node:crypto"
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs"
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { getJson, setJson, type KvSqlite } from "../db/kv"
import type { CodeItem } from "../../../shared/structure"
import { SCANNER_GAP_KINDS, SCANNER_GAP_STATUSES, type ScannerGapExample, type ScannerGapView } from "../../../shared/structure-gaps"
import { loadReported, loadSnapshot } from "./kv-store"

export const SCANNER_GAPS_KEY = "structure.scannerGaps.v1"
export const SCANNER_GAP_LIMITS = { patterns: 500, examples: 5, seen: 400, projectIds: 200, installs: 500, items: 300, snippet: 200, signature: 160, stacks: 8 } as const

type Kind = (typeof SCANNER_GAP_KINDS)[number]
type Status = (typeof SCANNER_GAP_STATUSES)[number]

export interface StoredExample extends ScannerGapExample {
  /** Set on an example received from another install. */
  installId?: string
}
export interface StoredPattern {
  id: string
  kind: Kind
  language: string
  stacks: string[]
  signature: string
  /** Distinct items of this install ever seen with the pattern (kept when examples close). */
  count: number
  projects: number
  /** Short hashes: `projects`/`count` stay exact without keeping names. */
  projectIds: string[]
  seen: string[]
  firstSeen: number
  lastSeen: number
  status: Status
  examples: StoredExample[]
  /** Per remote install (vendor side). */
  byInstall?: Record<string, { count: number; projects: number; at: number }>
  /** What the sender last sent for this pattern. */
  sent?: { count: number; projects: number }
  sentAt?: number
  exampleSentAt?: number
}
export interface GapsState { v: 1; patterns: StoredPattern[] }

const sha = (s: string) => createHash("sha256").update(s).digest("hex")

// ---- masking and normalisation ----
/** Hides credentials in a source line: URL userinfo, JWTs, values after password/token/secret/key, long tokens. */
export function maskSecrets(text: string, mask = "***"): string {
  return text
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@"'`]+@/gi, `$1${mask}@`)
    .replace(/\beyJ[\w-]{5,}\.[\w-]{5,}(?:\.[\w-]*)?/g, mask)
    .replace(/(\b[\w-]*(?:password|passwd|token|secret|key)[\w-]*["']?\s*[=:]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|[^\s,;)&}\]]+)/gi, `$1${mask}`)
    .replace(/\b[0-9a-fA-F]{24,}\b/g, mask)
    .replace(/[A-Za-z0-9+=_-]{32,}/g, (m) => (/\d/.test(m) || m.length >= 48 ? mask : m))
}

const LITERAL = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g

/** Last defensive pass over a signature: no literals, numbers, long tokens, absolute paths or e-mails survive it. Idempotent. */
export function stripSignature(signature: string): string {
  return signature
    .replace(LITERAL, '"…"')
    .replace(/\/(?:Users|home|srv|var|opt|tmp|root|etc|mnt)\/[^\s"'`)]*/g, '"…"')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '"…"')
    .replace(/\b\d+(?:\.\d+)?\b/g, "0")
    .replace(/[A-Za-z0-9+=_-]{24,}/g, "…")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SCANNER_GAP_LIMITS.signature)
}

/**
 * The shape of a source line: strings -> "…", numbers -> 0, the receiver of a decorator or call -> <var>,
 * whitespace collapsed. `@admin_bp.route("/api/x", methods=["GET"])` -> `@<var>.route("…", methods=["…"])`.
 */
export function normalizeSignature(line: string): string {
  let s = line.replace(LITERAL, '"…"').replace(/\s+(?:#|\/\/).*$/, "") // a trailing comment is not part of the shape
  s = maskSecrets(s, '"…"')
  s = s.replace(/\b\d+(?:\.\d+)?\b/g, "0").trim()
  s = s.replace(/^(@?)[A-Za-z_$][\w$]*(?=\.[A-Za-z_$][\w$]*\s*\()/, "$1<var>")
  return stripSignature(s)
}

export const patternId = (language: string, kind: string, signature: string): string => sha(`${language}\0${kind}\0${signature}`).slice(0, 16)

const LANGUAGES: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", go: "go", rb: "ruby", php: "php", java: "java", kt: "kotlin", kts: "kotlin", rs: "rust",
  cs: "csharp", ex: "elixir", exs: "elixir", swift: "swift", scala: "scala", sql: "sql", prisma: "prisma", dart: "dart",
  vue: "vue", svelte: "svelte", yml: "yaml", yaml: "yaml", json: "json", graphql: "graphql", gql: "graphql", proto: "protobuf",
}
export function languageOf(file: string): string {
  const ext = extname(file).slice(1).toLowerCase()
  if (!ext) return "other"
  return LANGUAGES[ext] ?? (ext.replace(/[^a-z0-9+#._-]/g, "").slice(0, 24) || "other")
}

// ---- frameworks of the nearest manifest ----
const FRAMEWORKS: [name: string, aliases: string[]][] = [
  ["express", ["express"]], ["fastify", ["fastify"]], ["koa", ["koa"]], ["hono", ["hono"]], ["nest", ["@nestjs/core"]], ["next", ["next"]],
  ["hapi", ["@hapi/hapi"]], ["restify", ["restify"]], ["trpc", ["@trpc/server"]], ["prisma", ["prisma", "@prisma/client"]], ["drizzle", ["drizzle-orm"]],
  ["typeorm", ["typeorm"]], ["sequelize", ["sequelize"]], ["mongoose", ["mongoose"]], ["knex", ["knex"]], ["bullmq", ["bullmq"]], ["bull", ["bull"]],
  ["amqplib", ["amqplib"]], ["kafkajs", ["kafkajs"]], ["socket.io", ["socket.io"]], ["graphql", ["graphql"]], ["apollo", ["@apollo/server", "apollo-server", "apollo-server-express"]],
  ["nuxt", ["nuxt"]], ["sveltekit", ["@sveltejs/kit"]], ["remix", ["@remix-run/node"]], ["adonis", ["@adonisjs/core"]], ["strapi", ["@strapi/strapi"]],
  ["flask", ["flask"]], ["django", ["django"]], ["drf", ["djangorestframework"]], ["fastapi", ["fastapi"]], ["starlette", ["starlette"]], ["sqlalchemy", ["sqlalchemy"]],
  ["celery", ["celery"]], ["tornado", ["tornado"]], ["aiohttp", ["aiohttp"]], ["pyramid", ["pyramid"]], ["bottle", ["bottle"]], ["sanic", ["sanic"]], ["falcon", ["falcon"]],
  ["peewee", ["peewee"]], ["pika", ["pika"]], ["psycopg2", ["psycopg2", "psycopg2-binary"]], ["pymongo", ["pymongo"]], ["dramatiq", ["dramatiq"]], ["grpc", ["grpcio"]],
  ["gin", ["gin-gonic/gin"]], ["echo", ["labstack/echo"]], ["fiber", ["gofiber/fiber"]], ["chi", ["go-chi/chi"]], ["gorilla-mux", ["gorilla/mux"]], ["gorm", ["gorm.io/gorm"]], ["sqlx", ["jmoiron/sqlx"]],
  ["actix", ["actix-web"]], ["axum", ["axum"]], ["rocket", ["rocket"]], ["diesel", ["diesel"]], ["warp", ["warp"]],
  ["rails", ["rails"]], ["sinatra", ["sinatra"]], ["grape", ["grape"]], ["sidekiq", ["sidekiq"]],
  ["laravel", ["laravel/framework"]], ["symfony", ["symfony/framework-bundle", "symfony/symfony"]], ["slim", ["slim/slim"]],
  ["spring-boot", ["spring-boot", "spring-boot-starter-web"]], ["micronaut", ["micronaut"]], ["quarkus", ["quarkus"]],
  ["phoenix", ["phoenix"]], ["ecto", ["ecto"]],
]
const MANIFESTS = ["package.json", "requirements.txt", "pyproject.toml", "Pipfile", "go.mod", "Cargo.toml", "composer.json", "Gemfile", "pom.xml", "build.gradle", "build.gradle.kts", "mix.exs"]
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")

function readText(path: string, max = 512 * 1024): string | null {
  try {
    const size = statSync(path).size
    if (size > max) return null
    return readFileSync(path, "utf8")
  } catch {
    return null
  }
}

function stacksOfManifest(name: string, text: string): string[] {
  const out = new Set<string>()
  if (name === "package.json" || name === "composer.json") {
    try {
      const j = JSON.parse(text) as Record<string, unknown>
      const deps = new Set<string>()
      for (const field of ["dependencies", "devDependencies", "peerDependencies", "require", "require-dev"]) {
        const v = j[field]
        if (v && typeof v === "object") for (const k of Object.keys(v)) deps.add(k.toLowerCase())
      }
      for (const [n, aliases] of FRAMEWORKS) if (aliases.some((a) => deps.has(a))) out.add(n)
      return [...out]
    } catch { /* fall through to text matching */ }
  }
  const lower = text.toLowerCase()
  for (const [n, aliases] of FRAMEWORKS) {
    if (aliases.some((a) => new RegExp(`(^|[^a-z0-9_.-])${escapeRe(a)}($|[^a-z0-9_-])`, "m").test(lower))) out.add(n)
  }
  return [...out]
}

/** Frameworks named in the manifests of the closest directory (from the file up to the root) that has any. */
export function detectStacks(root: string, file: string, cache: Map<string, string[]> = new Map()): string[] {
  const rootAbs = resolve(root)
  let dir = dirname(isAbsolute(file) ? file : join(rootAbs, file))
  const walked: string[] = []
  for (let i = 0; i < 24; i++) {
    if (dir !== rootAbs && !dir.startsWith(rootAbs + sep)) break
    const hit = cache.get(dir)
    if (hit) { walked.forEach((d) => cache.set(d, hit)); return hit }
    walked.push(dir)
    const found = MANIFESTS.filter((m) => existsSync(join(dir, m)))
    if (found.length > 0) {
      const names = new Set<string>()
      for (const m of found) {
        const text = readText(join(dir, m))
        if (text) for (const n of stacksOfManifest(m, text)) names.add(n)
      }
      const result = [...names].sort().slice(0, SCANNER_GAP_LIMITS.stacks)
      walked.forEach((d) => cache.set(d, result))
      return result
    }
    if (dir === rootAbs) break
    dir = dirname(dir)
  }
  walked.forEach((d) => cache.set(d, []))
  return []
}

// ---- source line ----
/** Line `line` (1-based) of `file` under one of the roots: trimmed, secrets masked, at most 200 chars. Null when unreadable. */
export function readSourceLine(roots: string[], file: string, line: number | null | undefined): { raw: string; snippet: string; root: string } | null {
  if (!line || line < 1) return null
  for (const root of roots) {
    const rootAbs = resolve(root)
    const abs = resolve(isAbsolute(file) ? file : join(rootAbs, file))
    const rel = relative(rootAbs, abs)
    if (rel.startsWith("..") || isAbsolute(rel)) continue
    try {
      if (!statSync(abs).isFile()) continue
      const fd = openSync(abs, "r")
      try {
        // the first MiB is enough: evidence lines of a source file sit far above it
        const buf = Buffer.alloc(1024 * 1024)
        const n = readSync(fd, buf, 0, buf.length, 0)
        const lines = buf.subarray(0, n).toString("utf8").split(/\r?\n/)
        const raw = lines[line - 1]
        if (raw === undefined) continue
        const trimmed = raw.trim().slice(0, SCANNER_GAP_LIMITS.snippet * 4)
        return { raw: trimmed, snippet: maskSecrets(trimmed).slice(0, SCANNER_GAP_LIMITS.snippet).trim(), root: rootAbs }
      } finally {
        closeSync(fd)
      }
    } catch { /* try the next root */ }
  }
  return null
}

// ---- store ----
export function loadGapsState(sqlite?: KvSqlite): GapsState {
  try {
    const raw = getJson<GapsState>(SCANNER_GAPS_KEY, sqlite)
    if (raw && raw.v === 1 && Array.isArray(raw.patterns)) return raw
  } catch { /* corrupt value: start empty */ }
  return { v: 1, patterns: [] }
}

export function saveGapsState(state: GapsState, sqlite?: KvSqlite): void {
  setJson(SCANNER_GAPS_KEY, state, sqlite)
}

/** Drops patterns above the limit: closed and ignored ones first, then the least seen. */
export function boundPatterns(patterns: StoredPattern[]): StoredPattern[] {
  if (patterns.length <= SCANNER_GAP_LIMITS.patterns) return patterns
  const rank = (p: StoredPattern) => (p.status === "open" ? 1 : 0)
  const keep = [...patterns].sort((a, b) => rank(b) - rank(a) || b.lastSeen - a.lastSeen).slice(0, SCANNER_GAP_LIMITS.patterns)
  const ids = new Set(keep.map((p) => p.id))
  return patterns.filter((p) => ids.has(p.id))
}

const newPattern = (id: string, kind: Kind, language: string, signature: string, now: number): StoredPattern => ({
  id, kind, language, stacks: [], signature, count: 0, projects: 0, projectIds: [], seen: [], firstSeen: now, lastSeen: now, status: "open", examples: [],
})

const unionStacks = (a: string[], b: string[]) => [...new Set([...a, ...b])].sort().slice(0, SCANNER_GAP_LIMITS.stacks)

const hasRemote = (p: StoredPattern) => Object.keys(p.byInstall ?? {}).length > 0 || p.examples.some((e) => e.installId)

export interface GapSyncInput {
  projectId: string
  projectName: string
  /** Folders to read evidence files from, first match wins. */
  roots: string[]
  /** The project's current gaps: reported items the scanner snapshot does not have. */
  items: CodeItem[]
  now?: number
}

/**
 * Brings the tracker in line with a project's current gaps: new items join their pattern (count, project, example),
 * examples of this project whose item is no longer a gap are dropped, and a pattern left without examples is `fixed`.
 */
export function syncScannerGaps(input: GapSyncInput, sqlite?: KvSqlite): { patterns: number; open: number } {
  const now = input.now ?? Date.now()
  const state = loadGapsState(sqlite)
  const before = JSON.stringify(state)
  const byId = new Map(state.patterns.map((p) => [p.id, p]))
  const stackCache = new Map<string, string[]>()
  const projectHash = sha(input.projectId).slice(0, 8)
  /** pattern id -> keys of this project's current gap items. */
  const current = new Map<string, Set<string>>()

  for (const item of input.items.slice(0, SCANNER_GAP_LIMITS.items)) {
    const ev = item.evidence[0]
    if (!ev) continue
    const src = readSourceLine(input.roots, ev.file, ev.line)
    if (!src || !src.raw) continue
    const language = languageOf(ev.file)
    const signature = normalizeSignature(src.raw)
    const kind = item.kind as Kind
    const id = patternId(language, kind, signature)
    let p = byId.get(id)
    if (!p) { p = newPattern(id, kind, language, signature, now); byId.set(id, p) }
    const keys = current.get(id) ?? new Set<string>()
    keys.add(item.key)
    current.set(id, keys)

    const seenKey = sha(`${input.projectId}\0${kind}\0${item.key}`).slice(0, 10)
    if (!p.seen.includes(seenKey)) {
      p.seen.push(seenKey)
      if (p.seen.length > SCANNER_GAP_LIMITS.seen) p.seen.shift()
      p.count += 1
    }
    if (!p.projectIds.includes(projectHash) && p.projectIds.length < SCANNER_GAP_LIMITS.projectIds) p.projectIds.push(projectHash)
    p.projects = p.projectIds.length
    p.stacks = unionStacks(p.stacks, detectStacks(src.root, ev.file, stackCache))
    p.lastSeen = now
    if (p.status === "fixed") p.status = "open"
    const example: StoredExample = { projectId: input.projectId, projectName: input.projectName, file: ev.file, line: ev.line ?? null, snippet: src.snippet, key: item.key, name: item.name }
    const at = p.examples.findIndex((e) => !e.installId && e.projectId === input.projectId && e.key === item.key)
    if (at >= 0) p.examples[at] = example
    else p.examples.push(example)
    while (p.examples.length > SCANNER_GAP_LIMITS.examples) p.examples.shift()
  }

  // auto-close: examples of this project that are not a current gap any more
  for (const p of byId.values()) {
    const keys = current.get(p.id)
    const kept = p.examples.filter((e) => e.installId || e.projectId !== input.projectId || keys?.has(e.key))
    if (kept.length !== p.examples.length) {
      p.examples = kept
      if (kept.length === 0 && !hasRemote(p) && p.status === "open") p.status = "fixed"
    }
  }

  state.patterns = boundPatterns([...byId.values()])
  if (JSON.stringify(state) !== before) saveGapsState(state, sqlite)
  return { patterns: state.patterns.length, open: state.patterns.filter((p) => p.status === "open").length }
}

export interface ProjectSyncInput {
  projectId: string
  projectName: string
  roots: string[]
  now?: number
}

/** The project's gaps (agent-reported items missing from the scanner's snapshot) and a sync of the tracker. Never throws. */
export function syncProjectScannerGaps(input: ProjectSyncInput, sqlite?: KvSqlite): void {
  try {
    const reported = loadReported(input.projectId, sqlite)
    const have = new Set((loadSnapshot(input.projectId, "main", sqlite)?.items ?? []).map((i) => i.key))
    const items = (reported?.items ?? []).filter((i) => i.origin === "agent" && !have.has(i.key))
    syncScannerGaps({ ...input, items }, sqlite)
  } catch (error) {
    console.warn(`[structure] scanner gaps sync failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// ---- views ----
export function toView(p: StoredPattern): ScannerGapView {
  const remote = Object.values(p.byInstall ?? {})
  const installs = remote.length
  return {
    id: p.id, kind: p.kind, language: p.language, stacks: p.stacks, signature: p.signature,
    count: p.count + remote.reduce((n, r) => n + r.count, 0),
    projects: p.projects + remote.reduce((n, r) => n + r.projects, 0),
    firstSeen: p.firstSeen, lastSeen: p.lastSeen, status: p.status,
    examples: p.examples.map(({ installId, ...e }) => (installId ? { ...e, projectId: `install:${installId.slice(0, 8)}`, projectName: `install ${installId.slice(0, 8)}` } : e)),
    sentAt: p.sentAt ?? null, exampleSentAt: p.exampleSentAt ?? null,
    ...(installs > 0 ? { installs } : {}),
  }
}

const ORDER: Record<Status, number> = { open: 0, ignored: 1, fixed: 2 }

/** All patterns, open first then by count; with a project only the patterns that project has (its examples only). */
export function listScannerGaps(opts: { projectId?: string } = {}, sqlite?: KvSqlite): { gaps: ScannerGapView[]; open: number } {
  const hash = opts.projectId ? sha(opts.projectId).slice(0, 8) : null
  const views = loadGapsState(sqlite).patterns
    .filter((p) => !hash || p.projectIds.includes(hash) || p.examples.some((e) => e.projectId === opts.projectId))
    .map((p) => {
      const v = toView(p)
      return hash ? { ...v, examples: v.examples.filter((e) => e.projectId === opts.projectId) } : v
    })
    .sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.count - a.count || b.lastSeen - a.lastSeen)
  return { gaps: views, open: views.filter((v) => v.status === "open").length }
}

export function setScannerGapStatus(id: string, status: "open" | "ignored", sqlite?: KvSqlite): boolean {
  const state = loadGapsState(sqlite)
  const p = state.patterns.find((x) => x.id === id)
  if (!p) return false
  p.status = status === "open" && p.examples.length === 0 && !hasRemote(p) ? "fixed" : status
  saveGapsState(state, sqlite)
  return true
}

// ---- remote reports (vendor side) ----
export interface RemotePattern { id: string; kind: Kind; language: string; stacks: string[]; signature: string; count: number; projects: number }

/** Merges one install's patterns: its counts replace its previous counts, so a re-send never double counts. */
export function applyRemotePatterns(installId: string, patterns: RemotePattern[], sqlite?: KvSqlite, now: number = Date.now()): number {
  const state = loadGapsState(sqlite)
  const byId = new Map(state.patterns.map((p) => [p.id, p]))
  for (const r of patterns) {
    const signature = stripSignature(r.signature)
    const id = patternId(r.language, r.kind, signature)
    let p = byId.get(id)
    if (!p) { p = newPattern(id, r.kind, r.language, signature, now); byId.set(id, p) }
    const installs = (p.byInstall ??= {})
    installs[installId] = { count: r.count, projects: r.projects, at: now }
    const ids = Object.keys(installs)
    if (ids.length > SCANNER_GAP_LIMITS.installs) {
      const oldest = ids.sort((a, b) => installs[a]!.at - installs[b]!.at)[0]!
      delete installs[oldest]
    }
    p.stacks = unionStacks(p.stacks, r.stacks)
    p.lastSeen = now
    if (p.status === "fixed") p.status = "open"
  }
  state.patterns = boundPatterns([...byId.values()])
  saveGapsState(state, sqlite)
  return patterns.length
}

export interface RemoteExample extends RemotePattern { file: string; snippet: string }

/** Stores one example another install chose to send; the pattern is created when the vendor has not seen it. */
export function applyRemoteExample(installId: string, input: RemoteExample, sqlite?: KvSqlite, now: number = Date.now()): void {
  const state = loadGapsState(sqlite)
  const signature = stripSignature(input.signature)
  const id = patternId(input.language, input.kind, signature)
  let p = state.patterns.find((x) => x.id === id)
  if (!p) { p = newPattern(id, input.kind, input.language, signature, now); state.patterns.push(p) }
  const snippet = maskSecrets(input.snippet).slice(0, SCANNER_GAP_LIMITS.snippet)
  const file = basename(input.file).slice(0, 120)
  if (!p.examples.some((e) => e.installId === installId && e.snippet === snippet)) {
    p.examples.push({ projectId: "", projectName: "", file, line: null, snippet, key: "", name: "", installId })
    while (p.examples.length > SCANNER_GAP_LIMITS.examples) p.examples.shift()
  }
  p.stacks = unionStacks(p.stacks, input.stacks)
  p.lastSeen = now
  if (p.status === "fixed") p.status = "open"
  state.patterns = boundPatterns(state.patterns)
  saveGapsState(state, sqlite)
}

// ---- bug report text ----
const iso = (t: number) => new Date(t).toISOString().slice(0, 10)

/** A ready text for a scanner bug or a task: the pattern, where it was seen and what the scanner should learn. */
export function buildGapReport(view: ScannerGapView): string {
  const stacks = view.stacks.length > 0 ? view.stacks.join(", ") : "none detected"
  const lines: string[] = [
    `# Scanner gap: ${view.kind} in ${view.language}`,
    "",
    `The AI agent found this ${view.kind} in code, but the static scanner did not.`,
    "",
    `- Pattern: \`${view.signature || "(empty)"}\``,
    `- Pattern id: ${view.id}`,
    `- Language: ${view.language}`,
    `- Frameworks (nearest manifest): ${stacks}`,
    `- Seen ${view.count} time(s) in ${view.projects} project(s)${view.installs ? ` across ${view.installs} other install(s)` : ""}`,
    `- First seen ${iso(view.firstSeen)}, last seen ${iso(view.lastSeen)}`,
    `- Status: ${view.status}`,
    "",
    "## Examples",
    "",
  ]
  if (view.examples.length === 0) lines.push("No examples are kept (the scanner now finds them).")
  for (const e of view.examples) {
    lines.push(`- ${e.projectName ? `${e.projectName}: ` : ""}\`${e.file}${e.line ? `:${e.line}` : ""}\`${e.name ? ` (${e.name})` : ""}`, "  ```", `  ${e.snippet}`, "  ```")
  }
  lines.push(
    "",
    "## What the scanner should learn",
    "",
    `Recognise lines shaped like \`${view.signature || "(empty)"}\` as a ${view.kind} when the project uses ${stacks === "none detected" ? "this language" : stacks}, and report the item with the same key the agent used${view.examples[0]?.key ? ` (for example \`${view.examples[0].key}\`)` : ""}.`,
    "Add the rule to the extractor (src/main/lib/structure/extract/), put one of the examples above into a fixture, and check that the item is found with exact confidence and the gap closes on the next scan.",
  )
  return lines.join("\n")
}
