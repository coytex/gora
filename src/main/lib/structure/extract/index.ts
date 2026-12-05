/** The deterministic extractor: static TypeScript analysis (Hono routes, Drizzle schemas, links between them). Runs no project code. */
import { dirname, relative } from "node:path"
import { STRUCTURE_LIMITS, type CodeItem, type LogicSnapshot } from "../../../../shared/structure"
import { makeAst } from "./ast"
import { extractDrizzleTables } from "./drizzle"
import { extractClients } from "./clients"
import { extractFlows } from "./flow"
import { extractHonoEndpoints } from "./hono"
import { extractNodeHttp } from "./node-http"
import { extractPrisma } from "./prisma"
import { extractLinks } from "./links"
import { buildLogicGraph } from "./logic-graph"
import { Project } from "./resolve"
import { StructureExtractorUnavailable, type ExtractCtx, type ExtractOptions, type ExtractResult, type TS } from "./types"
import { extractPython } from "./python"
import { isJsFile, looksBundled, nodeFs, toPosix, walkRoot } from "./walk"

export { StructureExtractorUnavailable } from "./types"
export type { ExtractOptions, ExtractResult, ExtractorFs } from "./types"
export { extractHonoEndpoints } from "./hono"
export { extractDrizzleTables } from "./drizzle"
export { extractNodeHttp } from "./node-http"
export { extractPrisma } from "./prisma"
export { extractLinks } from "./links"
export { readZodFields } from "./zod"
export { verifyEvidence } from "../verify-evidence"

async function loadTypescript(opts: ExtractOptions): Promise<TS> {
  if (opts.ts) return opts.ts
  try {
    const mod = (await (opts.loadTypescript ?? (() => import("typescript") as unknown as Promise<TS>))()) as TS & { default?: TS }
    const ts = mod.default && typeof mod.default.createSourceFile === "function" ? mod.default : mod
    if (typeof ts.createSourceFile !== "function") throw new Error("typescript has no createSourceFile")
    return ts
  } catch (error) {
    throw new StructureExtractorUnavailable(`TypeScript is not available: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const MAX_FILE_CHARS = 1_000_000
const FLOW_BUDGET_MS = 12_000

const scriptKindOf = (ts: TS, abs: string) => /\.(js|mjs|cjs)$/.test(abs) ? ts.ScriptKind.JS : abs.endsWith(".jsx") ? ts.ScriptKind.JSX : abs.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

export async function extractStructure(opts: ExtractOptions): Promise<ExtractResult> {
  const now = opts.now ?? Date.now
  const started = now()
  const maxFiles = opts.maxFiles ?? 3000
  const budgetMs = opts.budgetMs ?? 20_000
  const ts = await loadTypescript(opts)
  const fs = opts.fs ?? nodeFs
  const root = opts.root
  const warnings: string[] = []
  let truncated = false
  const warn = (message: string) => { if (warnings.length < 50 && !warnings.includes(message)) warnings.push(message.slice(0, 300)) }
  const expired = () => now() - started >= budgetMs

  const ast = makeAst(ts)
  const project = new Project(ts, ast, root, fs)
  const listing = await walkRoot(root, fs, opts.excludeDirs, opts.scopeDirs)
  const under = (rel: string, dir: string) => rel === dir || rel.startsWith(`${dir}/`)
  const relOf = (abs: string) => toPosix(relative(root, abs))
  const inScope = (abs: string) => {
    const rel = relOf(abs)
    if (opts.excludeDirs?.some((d) => d && under(rel, d))) return false
    return !opts.scopeDirs || !rel.includes("/") || opts.scopeDirs.some((d) => under(rel, d))
  }
  if (opts.scopeDirs || opts.excludeDirs?.length) {
    listing.sources = listing.sources.filter(inScope)
    listing.packages = listing.packages.filter(inScope)
    listing.tsconfigs = listing.tsconfigs.filter(inScope)
    listing.pySources = listing.pySources.filter(inScope)
    listing.sqlFiles = listing.sqlFiles.filter(inScope)
    listing.prismaFiles = listing.prismaFiles.filter(inScope)
  }
  if (opts.primaryDir) {
    const first = listing.sources.filter((a) => under(relOf(a), opts.primaryDir!))
    listing.sources = [...first, ...listing.sources.filter((a) => !under(relOf(a), opts.primaryDir!))]
    listing.pySources = [...listing.pySources.filter((a) => under(relOf(a), opts.primaryDir!)), ...listing.pySources.filter((a) => !under(relOf(a), opts.primaryDir!))]
  }
  let sources = listing.sources
  if (sources.length > maxFiles) {
    // with a primary folder the list starts with its own files: cutting only the tail (shared libraries) is not a truncation of the unit
    const own = opts.primaryDir ? sources.filter((a) => under(relOf(a), opts.primaryDir!)).length : sources.length
    sources = sources.slice(0, maxFiles)
    if (own > maxFiles || !opts.primaryDir) {
      truncated = true
      warn(`Truncated: more than ${maxFiles} source files, only the first ${maxFiles} were scanned`)
    }
  }

  let scanned = 0
  let bundledSkipped = 0
  for (const abs of sources) {
    if (expired()) {
      truncated = true
      warn(`Truncated: the time budget (${budgetMs} ms) ran out after ${scanned} files`)
      break
    }
    const file = toPosix(abs)
    try {
      const text = await fs.readFile(abs)
      if (text.length > MAX_FILE_CHARS) {
        warn(`${toPosix(relative(root, abs))}: skipped, file is larger than ${MAX_FILE_CHARS} characters`)
        continue
      }
      if (isJsFile(abs) && looksBundled(text)) { bundledSkipped++; continue }
      const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKindOf(ts, abs))
      const diagnostics = (sf as unknown as { parseDiagnostics?: { start?: number }[] }).parseDiagnostics ?? []
      if (diagnostics.length > 0) {
        const line = diagnostics[0]?.start !== undefined ? sf.getLineAndCharacterOfPosition(diagnostics[0].start).line + 1 : 1
        warn(`${toPosix(relative(root, abs))}:${line}: syntax error, the file is only partly analysed`)
      }
      project.addFile(abs, sf)
      scanned++
    } catch (error) {
      warn(`${toPosix(relative(root, abs))}: cannot read (${error instanceof Error ? error.message : String(error)})`)
    }
    if (scanned % 25 === 0) await tick()
  }

  if (bundledSkipped > 0) warn(`${bundledSkipped} minified or bundled JavaScript file${bundledSkipped === 1 ? "" : "s"} skipped`)
  await project.loadConfigs(listing.packages, listing.tsconfigs)
  const packageJsons: ExtractCtx["packageJsons"] = []
  for (const abs of listing.packages) {
    try {
      const json = JSON.parse(await fs.readFile(abs)) as Record<string, unknown>
      packageJsons.push({ dir: toPosix(dirname(abs)), json })
    } catch { /* unreadable or invalid: ignored */ }
  }
  const ctx: ExtractCtx = { ts, root, warn, ast, project, handlers: new Map(), tables: [], expired, packageJsons }
  if (opts.clientsOnly) {
    const found = extractClients({ ...ctx, warn: () => undefined }, [], packageJsons, [])
    const logic: LogicSnapshot = { v: 1, source: "extract", extractedAt: now(), flows: [], apps: found.apps, clientCalls: found.clientCalls, modules: [], edges: [], truncated: truncated, warnings: [] }
    return { items: [], stacks: [], filesScanned: scanned, truncated, warnings, durationMs: now() - started, logic }
  }
  const items = new Map<string, CodeItem>()
  const put = (list: CodeItem[]) => { for (const item of list) if (!items.has(item.key)) items.set(item.key, item) }

  await tick()
  const honoEndpoints = extractHonoEndpoints(ctx)
  await tick()
  const node = extractNodeHttp(ctx)
  // helper scripts (dev mocks, seeders) start small servers of their own: not part of the service's API
  const inScripts = (e: CodeItem) => /(^|\/)scripts\//.test(e.evidence[0]?.file ?? "")
  const endpoints = [...honoEndpoints, ...node.endpoints.filter((e) => !honoEndpoints.some((h) => h.key === e.key))].filter((e) => !inScripts(e))
  await tick()
  const tableAndLinkItems = extractDrizzleTables(ctx)
  const prismaSources: { rel: string; text: string }[] = []
  for (const abs of listing.prismaFiles.slice(0, 40)) {
    try { prismaSources.push({ rel: toPosix(relative(root, abs)), text: await fs.readFile(abs) }) } catch { /* unreadable schema: skipped */ }
  }
  const prisma = extractPrisma(prismaSources)
  ctx.prismaModels = prisma.models
  const tables = [...tableAndLinkItems.filter((i) => i.kind === "table"), ...prisma.items]
  await tick()
  const linkItems = extractLinks(ctx, endpoints, ctx.tables)
  // stage 2: flows, client apps and the map. Its own warnings and sub-budget (12 s), never fatal for the items.
  const logicWarnings: string[] = []
  const logicWarn = (message: string) => { if (logicWarnings.length < 50 && !logicWarnings.includes(message)) logicWarnings.push(message.slice(0, 300)) }
  const flowStart = now()
  const flowExpired = () => expired() || now() - flowStart >= FLOW_BUDGET_MS
  const emptyLogic = (): LogicSnapshot => ({ v: 1, source: "extract", extractedAt: now(), flows: [], apps: [], clientCalls: [], modules: [], edges: [], truncated: false, warnings: logicWarnings })
  let logic: LogicSnapshot = emptyLogic()
  const consumerItems: CodeItem[] = []
  try {
    await tick()
    const flowCtx: ExtractCtx = { ...ctx, warn: logicWarn }
    const fx = await extractFlows(flowCtx, endpoints, ctx.tables, { expired: flowExpired, tick })
    const cl = extractClients(flowCtx, endpoints, packageJsons, [...ctx.handlers.values()].flatMap((h) => h.map((x) => x.file)))
    const graph = buildLogicGraph({ flows: fx.flows, handlerFiles: fx.handlerFiles, apps: cl.apps, clientCalls: cl.clientCalls, consumers: fx.consumers })
    for (const c of fx.consumers) {
      consumerItems.push({
        key: c.queue, kind: "queue", name: c.name, evidence: [{ file: c.file, line: c.line }], confidence: "exact", origin: "extractor", details: { queueKind: c.queueKind },
      })
    }
    logic = {
      v: 1, source: "extract", extractedAt: now(), flows: fx.flows, apps: cl.apps, clientCalls: cl.clientCalls,
      modules: graph.modules, edges: graph.edges, truncated: fx.truncated || graph.truncated || flowExpired(), warnings: logicWarnings,
    }
    if (flowExpired() && !fx.truncated) logicWarn(`Truncated: the flow time budget (${FLOW_BUDGET_MS} ms) ran out`)
  } catch (error) {
    logicWarn(`flows not extracted: ${error instanceof Error ? error.message : String(error)}`)
    logic = { ...emptyLogic(), truncated: true }
  }

  put(endpoints)
  put(tables)
  put(node.events)
  put(linkItems.filter((i) => i.kind === "service" || i.kind === "queue"))
  put(consumerItems)
  put(tableAndLinkItems.filter((i) => i.kind === "link"))
  put(linkItems.filter((i) => i.kind === "link"))
  // Python backends (Flask, FastAPI, SQLAlchemy, SQL files); budget is what the cap leaves after the TypeScript files
  // the Python and SQL files keep a budget of their own: a full TypeScript list must not silently drop the SQL migrations
  const py = await extractPython({ root, fs, pySources: listing.pySources, sqlFiles: listing.sqlFiles, maxFiles: Math.max(maxFiles - sources.length, Math.min(300, Math.floor(maxFiles / 2))), expired, warn, rel: (abs) => toPosix(relative(root, abs)) })
  put(py.items)
  scanned += py.scanned
  if (py.truncated) truncated = true
  if (expired() && !truncated) {
    truncated = true
    warn(`Truncated: the time budget (${budgetMs} ms) ran out`)
  }

  let all = [...items.values()]
  if (all.length > STRUCTURE_LIMITS.items) {
    all = all.slice(0, STRUCTURE_LIMITS.items)
    truncated = true
    warn(`Truncated: more than ${STRUCTURE_LIMITS.items} items`)
  }
  // stack registration: one line per adapter (a new language adapter adds its own next to these)
  const stacks: string[] = []
  if (honoEndpoints.length > 0) stacks.push("hono")
  if (tableAndLinkItems.some((i) => i.kind === "table")) stacks.push("drizzle")
  for (const s of node.stacks) if (!stacks.includes(s)) stacks.push(s)
  if (prisma.items.length > 0) stacks.push("prisma")
  stacks.push(...py.stacks)
  return { items: all, stacks, filesScanned: scanned, truncated, warnings, durationMs: now() - started, logic }
}
