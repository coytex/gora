import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { CodeItem } from "../../../../shared/structure"
import { extractStructure, type ExtractorFs } from "../extract"

const here = dirname(fileURLToPath(import.meta.url))
export const FIXTURE_DIR = join(here, "..", "__fixtures__", "shop")

/**
 * A temp copy of the fixture, so the extractor sees it as a root of its own (no ".claude/worktrees"
 * segment above it). The two ignored files are written again: `dist/` is gitignored in this repo,
 * so a checkout may not carry the fixture's dist file.
 */
export function copyFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "structure-shop-"))
  const root = join(dir, "shop")
  cpSync(FIXTURE_DIR, root, { recursive: true })
  const dist = join(root, "apps/api/dist/ignored.ts")
  if (!existsSync(dist)) {
    mkdirSync(dirname(dist), { recursive: true })
    writeFileSync(
      dist,
      "import { Hono } from 'hono'\nconst r = new Hono()\nr.get('/dist-should-not-appear', (c) => c.json({}))\nexport default r\n",
    )
  }
  return root
}

export const MONOREPO_DIR = join(here, "..", "__fixtures__", "monorepo")
/** A temp copy of the multi-service fixture monorepo (services/api, billing, worker, reports; apps/web; docker-compose.yml). */
export function copyMonorepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "structure-mono-"))
  const root = join(dir, "monorepo")
  cpSync(MONOREPO_DIR, root, { recursive: true })
  return root
}

let cached: ReturnType<typeof extractStructure> | null = null
let cachedRoot = ""
/** One extraction of the fixture shared by the files of a test run. */
export function extractFixture(): { root: string; result: ReturnType<typeof extractStructure> } {
  if (!cached) {
    cachedRoot = copyFixture()
    cached = extractStructure({ root: cachedRoot })
  }
  return { root: cachedRoot, result: cached }
}

/** In-memory filesystem for the injectable `fs` option. Paths are relative to `root`. */
export function memFs(root: string, files: Record<string, string>): ExtractorFs {
  const abs = (rel: string) => `${root}/${rel}`
  const map = new Map(Object.entries(files).map(([rel, text]) => [abs(rel), text]))
  return {
    async listFiles() {
      return [...map.keys()]
    },
    async readFile(p: string) {
      const text = map.get(p)
      if (text === undefined) throw new Error(`ENOENT: ${p}`)
      return text
    },
    async exists(p: string) {
      return map.has(p)
    },
  }
}

export async function extractMem(files: Record<string, string>, opts: Record<string, unknown> = {}) {
  const root = "/mem"
  return extractStructure({ root, fs: memFs(root, files), ...opts })
}

export const byKey = (items: readonly CodeItem[], key: string): CodeItem => {
  const it = items.find((i) => i.key === key)
  if (!it) throw new Error(`no item ${key}; have: ${items.map((i) => i.key).join("\n")}`)
  return it
}

export const endpoints = (items: readonly CodeItem[]) => items.filter((i) => i.kind === "endpoint")
export const tables = (items: readonly CodeItem[]) => items.filter((i) => i.kind === "table")
export const linkItems = (items: readonly CodeItem[]) => items.filter((i) => i.kind === "link")

export const hasLink = (items: readonly CodeItem[], from: string, relation: string, to: string): boolean =>
  linkItems(items).some((l) => l.details?.from === from && l.details?.relation === relation && l.details?.to === to)

export const linksFrom = (items: readonly CodeItem[], from: string) => linkItems(items).filter((l) => l.details?.from === from)

// ---- stage 2 helpers (flows) ----
export const FLOW_SCHEMA = `import { pgTable, uuid, text, integer } from 'drizzle-orm/pg-core'
export const items = pgTable('items', { id: uuid('id').primaryKey(), name: text('name'), qty: integer('qty'), ownerId: uuid('owner_id') })
export const owners = pgTable('owners', { id: uuid('id').primaryKey(), name: text('name') })
`

export const FLOW_KEY = "endpoint:POST /x"

/** A project with one route `POST /x` whose handler body is `body`; `extra` adds or replaces files, `imports` adds import lines to routes.ts. */
export async function flowOf(body: string, extra: Record<string, string> = {}, imports = "") {
  const files: Record<string, string> = {
    "schema.ts": FLOW_SCHEMA,
    "routes.ts": `import { Hono } from 'hono'\nimport { eq, ne, gt, lt, and, or, not, inArray, isNull, sql } from 'drizzle-orm'\nimport { items, owners } from './schema'\n${imports}\nexport const r = new Hono()\nr.post('/x', async (c) => {\n${body}\n})\n`,
    ...extra,
  }
  const result = await extractMem(files)
  return { ...result, flow: result.logic.flows.find((f) => f.key === FLOW_KEY), files }
}

import type { FlowStep } from "../../../../shared/structure"
/** Every step of a list, depth first (children of call/tx/branch included). */
export function allSteps(steps: readonly FlowStep[] | undefined): FlowStep[] {
  const out: FlowStep[] = []
  const visit = (list: readonly FlowStep[]) => {
    for (const s of list) {
      out.push(s)
      if (s.kind === "call" || s.kind === "tx") visit(s.steps)
      else if (s.kind === "branch") { visit(s.then); if (s.else) visit(s.else) }
    }
  }
  visit(steps ?? [])
  return out
}
export const dbSteps = (steps: readonly FlowStep[] | undefined) => allSteps(steps).filter((s): s is Extract<FlowStep, { kind: "db" }> => s.kind === "db")
