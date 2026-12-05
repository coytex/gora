/**
 * Unit detection: which folders of a project are its OWN backends (workspace packages, docker-compose services, Procfile
 * processes, nested manifests). Static, language-neutral and cheap: it reads a few manifests and never runs project code.
 * A root counts as a backend only when it looks like one (a server framework dependency, a compose service with ports, a
 * Procfile web/worker entry); front-end apps stay client apps. One unit or none means a single-unit project.
 */
import { readFile, readdir } from "node:fs/promises"
import { join } from "node:path"
import { posix } from "node:path"
import { slug, type Unit, type UnitCopy, type UnitRuntime, type UnitSource } from "../../../shared/structure"
import { parseYaml } from "./mini-yaml"
import { detectCopyDirs, underDir } from "./repo-layout"

export interface DetectFs {
  /** Text of a file relative to the project root; null when missing or unreadable. */
  readText(rel: string): Promise<string | null>
  /** Entries of a folder relative to the project root; null when it does not exist. */
  listDir(rel: string): Promise<{ name: string; dir: boolean }[] | null>
}

export const nodeDetectFs = (root: string): DetectFs => ({
  async readText(rel) {
    try { return await readFile(join(root, rel), "utf8") } catch { return null }
  },
  async listDir(rel) {
    try {
      const entries = await readdir(join(root, rel), { withFileTypes: true })
      return entries.filter((e) => !e.isSymbolicLink()).map((e) => ({ name: e.name, dir: e.isDirectory() }))
    } catch { return null }
  },
})

/** A unit as detected, with what the cross-unit linker needs (not part of the wire contract). */
export interface DetectedUnit extends Unit {
  /** The docker-compose service name, when the unit came from compose. */
  composeService?: string
  /** Environment values of the compose service (`BILLING_URL` -> `http://billing:3001`). */
  env: Record<string, string>
  /** Compose database services the unit depends on or points at. */
  dbServices: string[]
  /** Database-style env var names (DATABASE_URL...) the unit's compose entry or code mentions. */
  dbVars: string[]
  /** The first manifest file of the unit (relative to the project root), for evidence. */
  manifestFile?: string
  /** Source files the unit holds (TypeScript and Python, tests left out; capped): what the file budget is shared by. */
  size?: number
  /** The shared libraries (folders) the unit's manifests or tsconfig refer to: read together with the unit, no others. */
  libs?: string[]
}

export interface ComposeService {
  name: string
  image: string
  build: string | null
  ports: number[]
  dependsOn: string[]
  env: Record<string, string>
  isDb: boolean
}

export interface Detection {
  units: DetectedUnit[]
  /** Folders of non-unit packages that are not front-end apps (shared libraries a unit may import). */
  libraries: string[]
  composeServices: ComposeService[]
  /** The first docker-compose file found. */
  composeFile: string | null
  /** Frameworks seen in every manifest of the project (also of folders that are not backends). */
  seen: string[]
  /** Folders that only copy another checkout (linked git worktrees, second clones): not services, not read. Relative to the root. */
  worktrees?: string[]
  /** Folders that copy one of the units (same package, near-identical tree): not services, not read; listed for the owner. */
  copies?: UnitCopy[]
}

const IGNORED = new Set([
  "node_modules", "dist", "build", "out", "target", "vendor", ".git", ".venv", "venv", "env", "__pycache__", ".next", ".turbo", ".gora",
  ".claude", "coverage", "tmp", "temp", "output", "outputs", "artifacts", ".idea", ".cache", ".tox", "site-packages", "__fixtures__", "__tests__", "bin", "obj", ".gradle", ".nuxt", ".svelte-kit",
])
const MAX_DEPTH = 4
const MAX_DIRS = 2000
const MANIFESTS = ["package.json", "pyproject.toml", "requirements.txt", "Pipfile", "go.mod", "Cargo.toml", "pom.xml", "build.gradle", "build.gradle.kts", "Gemfile", "composer.json"]
const COMPOSE_FILES = ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"]

// ---- what counts as a server framework, and the stack names we show ----
const NODE_STACKS: Record<string, string> = {
  hono: "hono", "@hono/node-server": "hono", "drizzle-orm": "drizzle", express: "express", fastify: "fastify", koa: "koa", "@koa/router": "koa",
  "@nestjs/core": "nestjs", "@hapi/hapi": "hapi", restify: "restify", "@trpc/server": "trpc", elysia: "elysia", "@adonisjs/core": "adonis", sails: "sails",
  "@apollo/server": "apollo", "apollo-server": "apollo", "graphql-yoga": "graphql-yoga", "@feathersjs/feathers": "feathers", polka: "polka",
  prisma: "prisma", "@prisma/client": "prisma", typeorm: "typeorm", sequelize: "sequelize", mongoose: "mongoose", knex: "knex",
  "socket.io": "socket.io", bullmq: "bullmq", bull: "bull", kafkajs: "kafkajs", amqplib: "amqplib", "pg-boss": "pg-boss",
}
const NODE_SERVER = new Set(["hono", "@hono/node-server", "express", "fastify", "koa", "@koa/router", "@nestjs/core", "@hapi/hapi", "restify", "@trpc/server", "elysia", "@adonisjs/core", "sails", "@apollo/server", "apollo-server", "graphql-yoga", "@feathersjs/feathers", "polka"])
const NODE_FRONT = new Set(["react", "react-dom", "vue", "svelte", "@sveltejs/kit", "vite", "@angular/core", "next", "nuxt", "expo", "react-native", "solid-js", "astro", "gatsby", "@remix-run/react", "electron", "preact", "lit"])
const PY_STACKS: Record<string, string> = {
  fastapi: "fastapi", flask: "flask", django: "django", starlette: "starlette", aiohttp: "aiohttp", tornado: "tornado", sanic: "sanic", litestar: "litestar",
  bottle: "bottle", falcon: "falcon", quart: "quart", sqlalchemy: "sqlalchemy", celery: "celery", alembic: "alembic",
}
const PY_SERVER = new Set(["fastapi", "flask", "django", "starlette", "aiohttp", "tornado", "sanic", "litestar", "bottle", "falcon", "quart"])
const GO_STACKS: [string, string][] = [["gin-gonic/gin", "gin"], ["labstack/echo", "echo"], ["gofiber/fiber", "fiber"], ["go-chi/chi", "chi"], ["gorilla/mux", "gorilla-mux"], ["google.golang.org/grpc", "grpc"], ["gorm.io/gorm", "gorm"]]
const GO_SERVER = new Set(["gin", "echo", "fiber", "chi", "gorilla-mux", "grpc"])
const RUST_STACKS = ["actix-web", "axum", "rocket", "warp", "tide", "poem"]
const JAVA_STACKS: [string, string][] = [["spring-boot", "spring-boot"], ["quarkus", "quarkus"], ["micronaut", "micronaut"], ["vertx", "vertx"], ["dropwizard", "dropwizard"], ["javalin", "javalin"]]
const RUBY_STACKS = ["rails", "sinatra", "hanami", "grape", "roda"]
const PHP_STACKS: [string, string][] = [["laravel/framework", "laravel"], ["symfony/framework-bundle", "symfony"], ["slim/slim", "slim"], ["cakephp/cakephp", "cakephp"]]

/** Stacks our extractor understands today; a new language adapter lists its stacks here. */
// stacks the extractor reads: TypeScript (Hono, Drizzle, Next.js, Express, Fastify, NestJS, tRPC, Prisma) and Python (Flask, FastAPI, SQLAlchemy)
const RECOGNISED = new Set(["hono", "drizzle", "flask", "fastapi", "sqlalchemy", "next", "express", "fastify", "nestjs", "prisma", "trpc"])
const TYPE_SHARE = new Set(["hono", "@trpc/server", "elysia"])
const WORKER_LIBS = new Set(["bullmq", "bull", "kafkajs", "amqplib", "pg-boss", "bee-queue", "agenda"])
const PROCFILE_SERVERS = /^(web|worker|api|server|consumer|jobs?)\b/
const DB_IMAGE = /(postgres|postgis|mysql|mariadb|mongo|cockroach|timescale|clickhouse|cassandra|couchdb|mssql|sqlserver)/i
const DB_VAR = /^(?:DATABASE|DB|POSTGRES(?:QL)?|PG|MYSQL|MARIADB|MONGO(?:DB)?)(?:_[A-Z0-9]+)*_(?:URL|URI|DSN|CONNECTION_STRING|HOST)$/

const tokens = (text: string): Set<string> => new Set((text.toLowerCase().match(/[a-z0-9@][a-z0-9@._/-]*/g) ?? []).map((t) => t.replace(/_/g, "-")))

interface Analysis {
  runtime: UnitRuntime
  hasManifest: boolean
  name: string | null
  stacks: string[]
  server: boolean
  frontOnly: boolean
  /** A queue or job library (bullmq, celery...): a worker with no HTTP server. */
  worker: boolean
  manifest: string | null
  /** The manifests and tsconfigs of the folder as text (bounded): where a reference to a shared library shows. */
  refText: string
}

async function analyse(fs: DetectFs, dir: string): Promise<Analysis> {
  const at = (f: string) => (dir ? `${dir}/${f}` : f)
  const stacks = new Set<string>()
  let runtime: UnitRuntime = "other"
  let hasManifest = false
  let name: string | null = null
  let server = false
  let front = false
  let worker = false
  let nextApi = false
  let manifest: string | null = null
  const set = (r: UnitRuntime) => { if (runtime === "other") runtime = r }

  const pkgText = await fs.readText(at("package.json"))
  if (pkgText !== null) {
    hasManifest = true
    manifest ??= at("package.json")
    set("node")
    try {
      const json = JSON.parse(pkgText) as Record<string, unknown>
      if (typeof json.name === "string") name = json.name
      const deps = new Set(Object.keys({ ...(json.dependencies as object), ...(json.devDependencies as object), ...(json.peerDependencies as object) }))
      for (const d of deps) {
        if (NODE_STACKS[d]) stacks.add(NODE_STACKS[d]!)
        if (NODE_SERVER.has(d)) server = true
        if (NODE_FRONT.has(d)) front = true
        if (WORKER_LIBS.has(d)) worker = true
      }
      if (deps.has("next")) {
        stacks.add("next")
        const api = await Promise.all(["app/api", "src/app/api", "pages/api", "src/pages/api"].map((p) => fs.listDir(at(p))))
        if (api.some((a) => a !== null)) { server = true; nextApi = true }
      }
      if (deps.has("nuxt") || deps.has("@sveltejs/kit") || deps.has("astro")) front = true
      // a front-end that only imports a typed-RPC library (hono/client, trpc client) is still a client, not a backend
      const strong = [...deps].some((d) => NODE_SERVER.has(d) && !TYPE_SHARE.has(d)) || nextApi
      if (front && !strong) server = false
    } catch { /* invalid package.json: no stacks */ }
  }
  const py = [await fs.readText(at("pyproject.toml")), await fs.readText(at("requirements.txt")), await fs.readText(at("Pipfile"))]
  if (py.some((t) => t !== null)) {
    hasManifest = true
    manifest ??= at(py[0] !== null ? "pyproject.toml" : py[1] !== null ? "requirements.txt" : "Pipfile")
    set("python")
    const toks = tokens(py.filter((t): t is string => t !== null).join("\n"))
    for (const [pkg, stack] of Object.entries(PY_STACKS)) if (toks.has(pkg)) { stacks.add(stack); if (PY_SERVER.has(pkg)) server = true }
    if (toks.has("celery") || toks.has("rq") || toks.has("dramatiq")) worker = true
  }
  const go = await fs.readText(at("go.mod"))
  if (go !== null) {
    hasManifest = true
    manifest ??= at("go.mod")
    set("go")
    const low = go.toLowerCase()
    for (const [needle, stack] of GO_STACKS) if (low.includes(needle)) { stacks.add(stack); if (GO_SERVER.has(stack)) server = true }
  }
  const cargo = await fs.readText(at("Cargo.toml"))
  if (cargo !== null) {
    hasManifest = true
    manifest ??= at("Cargo.toml")
    set("rust")
    const toks = tokens(cargo)
    for (const c of RUST_STACKS) if (toks.has(c)) { stacks.add(c); server = true }
  }
  const java = [await fs.readText(at("pom.xml")), await fs.readText(at("build.gradle")), await fs.readText(at("build.gradle.kts"))].filter((t): t is string => t !== null)
  if (java.length > 0) {
    hasManifest = true
    manifest ??= at(await fs.readText(at("pom.xml")) !== null ? "pom.xml" : "build.gradle")
    set("java")
    const low = java.join("\n").toLowerCase()
    for (const [needle, stack] of JAVA_STACKS) if (low.includes(needle)) { stacks.add(stack); server = true }
  }
  const gem = await fs.readText(at("Gemfile"))
  if (gem !== null) {
    hasManifest = true
    manifest ??= at("Gemfile")
    set("ruby")
    const toks = tokens(gem)
    for (const g of RUBY_STACKS) if (toks.has(g)) { stacks.add(g); server = true }
  }
  const composer = await fs.readText(at("composer.json"))
  if (composer !== null) {
    hasManifest = true
    manifest ??= at("composer.json")
    set("php")
    const low = composer.toLowerCase()
    for (const [needle, stack] of PHP_STACKS) if (low.includes(needle)) { stacks.add(stack); server = true }
  }
  const tsconfigs = await Promise.all(["tsconfig.json", "tsconfig.base.json"].map((f) => fs.readText(at(f))))
  const refText = [pkgText, ...py, ...tsconfigs].filter((t): t is string => t !== null).join("\n").slice(0, 100_000)
  return { runtime, hasManifest, name, stacks: [...stacks].slice(0, 12), server, frontOnly: front && !server, worker, manifest, refText }
}

// ---- globs ----
const globRe = (pattern: string): RegExp =>
  new RegExp(`^${pattern.split("/").map((seg) => (seg === "**" ? ".*" : seg.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]"))).join("/")}$`)

const cleanDir = (p: string): string | null => {
  const n = posix.normalize(p.trim().replace(/^\.\//, "").replace(/\/+$/, "") || ".")
  if (n === ".") return ""
  return n.startsWith("..") || posix.isAbsolute(n) ? null : n
}

/** Real folders matching workspace globs ("apps/*", "packages/**", "!packages/legacy"). */
async function expandGlobs(fs: DetectFs, patterns: string[]): Promise<string[]> {
  const out = new Set<string>()
  const negative = patterns.filter((p) => p.startsWith("!")).map((p) => globRe(cleanDir(p.slice(1)) ?? p.slice(1)))
  for (const raw of patterns) {
    if (raw.startsWith("!")) continue
    const pat = cleanDir(raw)
    if (pat === null) continue
    if (!/[*?]/.test(pat)) {
      if (pat && (await fs.listDir(pat)) !== null) out.add(pat)
      continue
    }
    const segs = pat.split("/")
    const visit = async (base: string, i: number, depth: number): Promise<void> => {
      if (out.size > 400 || depth > MAX_DEPTH + 1) return
      if (i === segs.length) { if (base) out.add(base); return }
      const seg = segs[i]!
      if (!/[*?]/.test(seg)) {
        const next = base ? `${base}/${seg}` : seg
        if ((await fs.listDir(next)) !== null) await visit(next, i + 1, depth + 1)
        return
      }
      const entries = (await fs.listDir(base)) ?? []
      if (seg === "**") {
        await visit(base, i + 1, depth)
        for (const e of entries) if (e.dir && !IGNORED.has(e.name) && !e.name.startsWith(".")) await visit(base ? `${base}/${e.name}` : e.name, i, depth + 1)
        return
      }
      const re = globRe(seg)
      for (const e of entries) if (e.dir && !IGNORED.has(e.name) && re.test(e.name)) await visit(base ? `${base}/${e.name}` : e.name, i + 1, depth + 1)
    }
    await visit("", 0, 0)
  }
  return [...out].filter((d) => !negative.some((re) => re.test(d)))
}

// ---- docker-compose ----
const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

function portsOf(v: unknown): number[] {
  const out: number[] = []
  const push = (n: unknown) => { const x = Number(n); if (Number.isInteger(x) && x >= 1 && x <= 65535 && !out.includes(x)) out.push(x) }
  for (const p of asList(v)) {
    if (typeof p === "object" && p) { const r = asRecord(p); push(r.published); push(r.target); continue }
    // "3000", "3000:3001", "127.0.0.1:3000:3001", "3000-3005:3000-3005/tcp"
    const parts = String(p).replace(/\/(tcp|udp)$/i, "").split(":")
    for (const part of parts.slice(-2)) if (/^\d+$/.test(part)) push(part)
  }
  return out.slice(0, 8)
}

function envOf(v: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (Array.isArray(v)) {
    for (const item of v) { const s = String(item); const i = s.indexOf("="); out[i < 0 ? s : s.slice(0, i)] = i < 0 ? "" : s.slice(i + 1) }
  } else for (const [k, val] of Object.entries(asRecord(v))) out[k] = val === null || val === undefined ? "" : String(val)
  return out
}

async function readCompose(fs: DetectFs): Promise<ComposeService[]> {
  const out: ComposeService[] = []
  for (const file of COMPOSE_FILES) {
    const text = await fs.readText(file)
    if (text === null) continue
    let doc: Record<string, unknown>
    try { doc = asRecord(parseYaml(text)) } catch { continue }
    for (const [name, raw] of Object.entries(asRecord(doc.services))) {
      if (out.some((s) => s.name === name)) continue
      const svc = asRecord(raw)
      const build = svc.build
      let context: string | null = null
      if (typeof build === "string") context = build
      else if (build && typeof build === "object") {
        const b = asRecord(build)
        context = typeof b.context === "string" ? b.context : "."
        // context "." with a dockerfile in a sub folder: the folder is the service
        if (cleanDir(context) === "" && typeof b.dockerfile === "string") {
          const d = cleanDir(posix.dirname(b.dockerfile))
          if (d) context = d
        }
      }
      const image = typeof svc.image === "string" ? svc.image : ""
      const dependsOn = Array.isArray(svc.depends_on) ? svc.depends_on.map(String) : Object.keys(asRecord(svc.depends_on))
      out.push({
        name, image, build: context, ports: portsOf(svc.ports), dependsOn, env: envOf(svc.environment),
        isDb: build === undefined && (DB_IMAGE.test(image) || DB_IMAGE.test(name)),
      })
    }
  }
  return out
}

// ---- Procfile ----
function readProcfile(text: string): { name: string; dir: string }[] {
  const out: { name: string; dir: string }[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Za-z0-9_-]+):\s*(.+)$/.exec(line.trim())
    if (!m || !PROCFILE_SERVERS.test(m[1]!)) continue
    const cmd = m[2]!
    const dir = /\bcd\s+([^\s;&|]+)/.exec(cmd)?.[1] ?? /--prefix[= ]([^\s;&|]+)/.exec(cmd)?.[1] ?? /\s-C\s+([^\s;&|]+)/.exec(cmd)?.[1] ?? /--chdir[= ]([^\s;&|]+)/.exec(cmd)?.[1] ?? ""
    out.push({ name: m[1]!, dir: cleanDir(dir) ?? "" })
  }
  return out
}

// ---- the walk for nested manifests ----
async function nestedManifestDirs(fs: DetectFs, skip: (dir: string) => boolean): Promise<string[]> {
  const found: string[] = []
  let visited = 0
  const visit = async (dir: string, depth: number): Promise<void> => {
    if (visited++ > MAX_DIRS) return
    if (skip(dir)) return
    const entries = await fs.listDir(dir)
    if (!entries) return
    if (depth > 0 && entries.some((e) => !e.dir && MANIFESTS.includes(e.name))) found.push(dir)
    if (depth >= MAX_DEPTH) return
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.dir && !IGNORED.has(e.name) && !e.name.startsWith(".")) await visit(dir ? `${dir}/${e.name}` : e.name, depth + 1)
    }
  }
  await visit("", 0)
  return found
}

const SCAN_EXT = /\.(ts|tsx|js|mjs|cjs|py|go|rs|java|kt|rb|php)$/
/** Database-style env var names mentioned by the code of a folder (bounded). */
async function scanDbVars(fs: DetectFs, dir: string, skip: (rel: string) => boolean): Promise<string[]> {
  const found = new Set<string>()
  let files = 0
  const visit = async (d: string, depth: number): Promise<void> => {
    if (depth > 6 || files >= 300) return
    const entries = await fs.listDir(d)
    if (!entries) return
    for (const e of entries) {
      const rel = d ? `${d}/${e.name}` : e.name
      if (e.dir) { if (!IGNORED.has(e.name) && !e.name.startsWith(".") && !skip(rel)) await visit(rel, depth + 1); continue }
      if (!SCAN_EXT.test(e.name) && !/^\.env(\.|$)/.test(e.name)) continue
      if (files++ >= 300) return
      const text = await fs.readText(rel)
      if (text === null || text.length > 200_000) continue
      for (const m of text.match(/[A-Z][A-Z0-9_]{2,}/g) ?? []) if (DB_VAR.test(m)) found.add(m)
    }
  }
  await visit(dir, 0)
  return [...found].sort().slice(0, 12)
}

async function dockerfilePorts(fs: DetectFs, dir: string): Promise<number[]> {
  const text = await fs.readText(dir ? `${dir}/Dockerfile` : "Dockerfile")
  if (!text) return []
  const out: number[] = []
  for (const m of text.matchAll(/^\s*EXPOSE\s+(.+)$/gim)) for (const p of m[1]!.split(/\s+/)) { const n = Number(p.replace(/\/\w+$/, "")); if (Number.isInteger(n) && n >= 1 && n <= 65535 && !out.includes(n)) out.push(n) }
  return out.slice(0, 4)
}

// ---- copies: the same package kept again (an audit snapshot, a backup, a candidate build) ----
/** A folder segment that says "this is a kept copy, not the live thing". Conventional names only, never a project's own. */
const SNAPSHOT_DIR = /^(audits?|archives?|archived|backups?|snapshots?|candidates?|baselines?|old|attic|trash|deprecated|copies|checkpoints?|dumps?|releases?-tmp)$/i
const snapshotLike = (dir: string) => dir.split("/").some((s) => SNAPSHOT_DIR.test(s))
const FP_SOURCE = /\.(ts|tsx|mts|js|jsx|mjs|cjs|py)$/
const FP_NOT_SOURCE = /(\.(test|spec)\.(ts|tsx|mts|js|jsx|mjs|cjs)|\.(min|bundle|chunk)\.[mc]?js|\.config\.[mc]?js|\.d\.(ts|mts)|(^|\/)test_[^/]*\.py|_test\.py)$/
/** Folders of static or built assets: their JavaScript is not the service's code. */
const FP_STATIC = new Set(["public", "static", "assets", "bundles"])
const FP_MAX_FILES = 3000

/** The source files of a folder, relative to it (bounded): the fingerprint two copies share. */
async function fingerprint(fs: DetectFs, dir: string, skip: (rel: string) => boolean): Promise<Set<string>> {
  const files = new Set<string>()
  let visited = 0
  const visit = async (d: string, depth: number): Promise<void> => {
    if (depth > 8 || files.size >= FP_MAX_FILES || visited++ > 1500) return
    const entries = await fs.listDir(d)
    if (!entries) return
    for (const e of entries) {
      const rel = d ? `${d}/${e.name}` : e.name
      if (e.dir) {
        if (!IGNORED.has(e.name) && !FP_STATIC.has(e.name) && !e.name.startsWith(".") && !skip(rel)) await visit(rel, depth + 1)
      } else if (FP_SOURCE.test(e.name) && !FP_NOT_SOURCE.test(e.name) && files.size < FP_MAX_FILES) files.add(dir ? rel.slice(dir.length + 1) : rel)
    }
  }
  await visit(dir, 0)
  return files
}

const overlap = (a: ReadonlySet<string>, b: ReadonlySet<string>): number => {
  const small = a.size <= b.size ? a : b
  const big = small === a ? b : a
  if (small.size === 0) return 0
  let hit = 0
  for (const f of small) if (big.has(f)) hit++
  return hit / small.size
}

// ---- the detection ----
interface Cand {
  dir: string
  source: UnitSource
  composeService?: string
  ports: number[]
  dependsOn: string[]
  env: Record<string, string>
  /** A compose service with ports or a Procfile web/worker entry points here. */
  declaredBackend: boolean
}
const SOURCE_RANK: Record<UnitSource, number> = { root: 0, compose: 1, procfile: 2, workspace: 3, manifest: 4, plan: 5 }

export async function detectUnits(root: string, deps: { fs?: DetectFs } = {}): Promise<Detection> {
  const fs = deps.fs ?? nodeDetectFs(root)
  // copies of another checkout (git worktrees, second clones) are not services: nothing below them is a candidate
  const worktrees = await detectCopyDirs(fs)
  const inCopy = (dir: string) => worktrees.some((w) => underDir(dir, w))
  const cands = new Map<string, Cand>()
  const add = (dir: string, source: UnitSource, extra: Partial<Cand> = {}) => {
    if (inCopy(dir)) return
    const src: UnitSource = dir === "" ? "root" : source
    const cur = cands.get(dir)
    if (!cur) { cands.set(dir, { dir, source: src, ports: [], dependsOn: [], env: {}, declaredBackend: false, ...extra }); return }
    if (SOURCE_RANK[src] < SOURCE_RANK[cur.source]) cur.source = src
    cur.composeService ??= extra.composeService
    cur.ports = [...new Set([...cur.ports, ...(extra.ports ?? [])])].slice(0, 8)
    cur.dependsOn = [...new Set([...cur.dependsOn, ...(extra.dependsOn ?? [])])]
    cur.env = { ...cur.env, ...(extra.env ?? {}) }
    cur.declaredBackend ||= extra.declaredBackend ?? false
  }

  // workspaces
  const workspaceGlobs: string[] = []
  const rootPkg = await fs.readText("package.json")
  if (rootPkg !== null) {
    try {
      const json = JSON.parse(rootPkg) as { workspaces?: unknown }
      const ws = Array.isArray(json.workspaces) ? json.workspaces : asList(asRecord(json.workspaces).packages)
      workspaceGlobs.push(...ws.filter((w): w is string => typeof w === "string"))
    } catch { /* ignored */ }
  }
  const pnpm = await fs.readText("pnpm-workspace.yaml")
  if (pnpm !== null) {
    try { workspaceGlobs.push(...asList(asRecord(parseYaml(pnpm)).packages).filter((w): w is string => typeof w === "string")) } catch { /* ignored */ }
  }
  const nx = await fs.readText("nx.json")
  if (nx !== null) {
    try {
      const layout = asRecord((JSON.parse(nx) as Record<string, unknown>).workspaceLayout)
      for (const d of [layout.appsDir ?? "apps", layout.libsDir ?? "libs"]) if (typeof d === "string") workspaceGlobs.push(`${d}/*`)
    } catch { workspaceGlobs.push("apps/*", "libs/*") }
  }
  if ((await fs.readText("turbo.json")) !== null && workspaceGlobs.length === 0) workspaceGlobs.push("apps/*", "packages/*", "services/*")
  for (const dir of await expandGlobs(fs, workspaceGlobs)) add(dir, "workspace")

  // docker-compose
  const compose = await readCompose(fs)
  for (const svc of compose) {
    if (svc.build === null) continue
    const dir = cleanDir(svc.build)
    if (dir === null || (await fs.listDir(dir)) === null) continue
    add(dir, "compose", { composeService: svc.name, ports: svc.ports, dependsOn: svc.dependsOn, env: svc.env, declaredBackend: svc.ports.length > 0 })
  }

  // Procfile
  const procfile = await fs.readText("Procfile")
  if (procfile !== null) for (const p of readProcfile(procfile)) if ((p.dir === "" || (await fs.listDir(p.dir)) !== null)) add(p.dir, "procfile", { declaredBackend: true })

  // nested manifests
  // a folder the workspace globs exclude ("!packages/legacy") is not picked up again as a nested manifest
  const excluded = workspaceGlobs.filter((p) => p.startsWith("!")).map((p) => globRe(cleanDir(p.slice(1)) ?? p.slice(1)))
  for (const dir of await nestedManifestDirs(fs, inCopy)) if (!excluded.some((re) => re.test(dir))) add(dir, "manifest")
  if (rootPkg !== null || (await Promise.all(MANIFESTS.map((m) => fs.readText(m)))).some((t) => t !== null)) add("", "root")

  // which candidates are backends
  const analysed = new Map<string, Analysis>()
  for (const c of cands.values()) analysed.set(c.dir, await analyse(fs, c.dir))
  const isUnit = (c: Cand): boolean => {
    const a = analysed.get(c.dir)!
    if (a.server) return true
    if (a.frontOnly) return false
    if (c.composeService && a.worker) return true
    return c.declaredBackend
  }
  let backends = [...cands.values()].filter(isUnit)
  // a nested manifest below another backend is a part of it, not a service of its own (compose, workspace and Procfile entries are)
  backends = backends.filter((c) => c.source !== "manifest" || !backends.some((o) => o !== c && o.dir !== "" && c.dir.startsWith(`${o.dir}/`)))
  backends.sort((a, b) => (a.dir === "" ? -1 : b.dir === "" ? 1 : a.dir < b.dir ? -1 : 1))

  const copyDirList: string[] = []
  const skipOf = (dir: string) => (rel: string) => inCopy(rel) || copyDirList.some((d) => rel === d || rel.startsWith(`${d}/`)) || backends.some((o) => o.dir !== dir && o.dir !== "" && (rel === o.dir || rel.startsWith(`${o.dir}/`)) && (dir === "" || o.dir.startsWith(`${dir}/`)))
  // copies: several candidates that are one package kept again. One canonical unit stays (its own .git, then outside snapshot-like
  // folders, then the shortest path, then the most files); the others are listed as copies and never read.
  const sizes = new Map<string, number>()
  const prints = new Map<string, Set<string>>()
  for (const c of backends) {
    if (c.dir === "") continue
    const fp = await fingerprint(fs, c.dir, skipOf(c.dir))
    prints.set(c.dir, fp)
    sizes.set(c.dir, fp.size)
  }
  const hasGit = new Map<string, boolean>()
  for (const c of backends) if (c.dir !== "") hasGit.set(c.dir, ((await fs.listDir(c.dir)) ?? []).some((e) => e.name === ".git"))
  const nameOf = (c: Cand) => (analysed.get(c.dir)!.name ?? "").trim().toLowerCase()
  /** Share of the files both folders hold (a bounded sample) whose text is identical; 1 when there is nothing to compare. Same paths alone do not make a copy. */
  const sameText = async (c: Cand, k: Cand): Promise<number> => {
    const a = prints.get(c.dir)!, b = prints.get(k.dir)!
    const common = [...a].filter((f) => b.has(f)).sort()
    const step = Math.max(1, Math.floor(common.length / 24))
    let compared = 0, same = 0
    for (let i = 0; i < common.length && compared < 16; i += step) {
      const [x, y] = await Promise.all([fs.readText(`${c.dir}/${common[i]}`), fs.readText(`${k.dir}/${common[i]}`)])
      if (x === null || y === null || (x.length < 40 && y.length < 40)) continue
      compared++
      if (x === y) same++
    }
    return compared === 0 ? 1 : same / compared
  }
  const isCopyOf = async (c: Cand, k: Cand): Promise<boolean> => {
    const a = prints.get(c.dir)!, b = prints.get(k.dir)!
    const small = Math.min(a.size, b.size)
    const o = overlap(a, b)
    const name = nameOf(c)
    // the same package name: a folder with no source at all (a built `dist` kept for an audit) or kept in a snapshot-like folder is a copy
    if (name && name === nameOf(k)) {
      if (a.size === 0) return true
      const snap = snapshotLike(c.dir) && !snapshotLike(k.dir)
      // a snapshot-like folder of the same package is a copy by its place alone (an audit candidate is edited, so its text drifts from the live one)
      return small >= 1 && o >= (snap ? 0.3 : 0.6) && (snapshotLike(c.dir) || (await sameText(c, k)) >= 0.5)
    }
    return o >= 0.9 && small >= 8 && (await sameText(c, k)) >= 0.8
  }
  const copyOfDir = new Map<string, string>()
  const nonRoot = backends.filter((c) => c.dir !== "").sort((a, b) =>
    Number(hasGit.get(b.dir)) - Number(hasGit.get(a.dir)) || Number(snapshotLike(a.dir)) - Number(snapshotLike(b.dir)) ||
    a.dir.split("/").length - b.dir.split("/").length || (sizes.get(b.dir) ?? 0) - (sizes.get(a.dir) ?? 0) || (a.dir < b.dir ? -1 : 1))
  const canon: Cand[] = []
  for (const c of nonRoot) {
    let k: Cand | undefined
    for (const o of canon) if (await isCopyOf(c, o)) { k = o; break }
    if (k) copyOfDir.set(c.dir, k.dir)
    else canon.push(c)
  }
  backends = backends.filter((c) => !copyOfDir.has(c.dir))
  copyDirList.push(...copyOfDir.keys())
  const isCopyDir = (rel: string) => copyDirList.some((d) => rel === d || rel.startsWith(`${d}/`))
  if (backends.some((c) => c.dir === "")) sizes.set("", (await fingerprint(fs, "", skipOf(""))).size)

  const used = new Set<string>()
  const keyFor = (c: Cand, a: Analysis): string => {
    const stripScope = (a.name ?? "").replace(/^@[^/]+\//, "")
    const base = slug(c.composeService ?? (c.dir ? posix.basename(c.dir) : stripScope)) || "root"
    let key = base
    for (let i = 2; used.has(key); i++) key = `${base}-${i}`
    used.add(key)
    return key
  }
  const dbNames = new Set(compose.filter((s) => s.isDb).map((s) => s.name))
  const units: DetectedUnit[] = []
  for (const c of backends) {
    const a = analysed.get(c.dir)!
    const key = keyFor(c, a)
    const stacks = a.stacks
    const dbServices = new Set<string>(c.dependsOn.filter((d) => dbNames.has(d)))
    for (const v of Object.values(c.env)) { const host = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:?#]+)/i.exec(v)?.[1]; if (host && dbNames.has(host)) dbServices.add(host) }
    const dbVars = new Set<string>(Object.keys(c.env).filter((k) => DB_VAR.test(k)))
    for (const v of await scanDbVars(fs, c.dir, skipOf(c.dir))) dbVars.add(v)
    const ports = [...new Set([...c.ports, ...(await dockerfilePorts(fs, c.dir))])].slice(0, 8)
    units.push({
      key, name: (a.name ?? "").replace(/^@[^/]+\//, "") || c.composeService || (c.dir ? posix.basename(c.dir) : key), dir: c.dir, runtime: a.runtime,
      stacks, recognised: stacks.some((s) => RECOGNISED.has(s)), source: c.source,
      ...(ports.length ? { ports } : {}),
      env: c.env, dbServices: [...dbServices], dbVars: [...dbVars].sort().slice(0, 12),
      ...(a.manifest ? { manifestFile: a.manifest } : {}),
      size: sizes.get(c.dir) ?? 0,
      ...(c.composeService ? { composeService: c.composeService } : {}),
      // filled below: dependsOn needs every unit's key
    })
  }
  const byService = new Map(units.filter((u) => u.composeService).map((u) => [u.composeService!, u.key]))
  for (const u of units) {
    const c = cands.get(u.dir)!
    const dependsOn = [...new Set(c.dependsOn.map((d) => byService.get(d)).filter((k): k is string => !!k && k !== u.key))]
    if (dependsOn.length) u.dependsOn = dependsOn
  }

  const unitDirs = new Set(units.map((u) => u.dir))
  const libraries = [...cands.values()].filter((c) => c.dir !== "" && !unitDirs.has(c.dir) && !isCopyDir(c.dir) && !snapshotLike(c.dir) && analysed.get(c.dir)!.hasManifest && !analysed.get(c.dir)!.frontOnly).map((c) => c.dir).sort()
  const seen = [...new Set([...analysed.values()].flatMap((a) => a.stacks))].sort()
  let composeFile: string | null = null
  for (const f of COMPOSE_FILES) if (composeFile === null && (await fs.readText(f)) !== null) composeFile = f
  // a unit reads only the libraries it names: another service's folder (a sibling package with its own SQL or schema) is not its code
  const refersTo = (text: string, lib: string): boolean => {
    const base = posix.basename(lib)
    const name = analysed.get(lib)?.name
    const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    if (name && new RegExp(`(^|[^\\w@/.-])${esc(name)}([^\\w-]|$)`).test(text)) return true
    return new RegExp(`(?:["':]|\\s)(?:\\.{1,2}/)+(?:[^"'\\s]*/)?${esc(base)}(?:/|["'\\s]|$)`).test(text)
  }
  for (const u of units) u.libs = libraries.filter((l) => refersTo(analysed.get(u.dir)?.refText ?? "", l))
  const keyOfDir = new Map(units.map((u) => [u.dir, u.key]))
  const copies: UnitCopy[] = [...copyOfDir].flatMap(([dir, of]) => {
    const ofKey = keyOfDir.get(of)
    const name = analysed.get(dir)?.name ?? ""
    return ofKey ? [{ name: (name.replace(/^@[^/]+\//, "") || posix.basename(dir)).slice(0, 120), dir: dir.slice(0, 300), of: ofKey }] : []
  }).sort((a, b) => (a.dir < b.dir ? -1 : 1)).slice(0, 60)
  return { units, libraries, composeServices: compose, composeFile, seen, worktrees, ...(copies.length ? { copies } : {}) }
}

/** The part of a Unit that goes to the wire (without the detection extras). */
export function toUnit(u: DetectedUnit): Unit {
  const { env: _env, dbServices: _db, dbVars: _vars, composeService: _svc, manifestFile: _mf, size: _size, libs: _libs, ...unit } = u
  void _env, _db, _vars, _svc, _mf, _size, _libs
  return unit
}
