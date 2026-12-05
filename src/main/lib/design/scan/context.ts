/**
 * Builds the context every extractor reads: the budgeted file listing, the read texts, the parsed sources, the structure extractor's
 * module resolver over them, and the detected apps. Read-only: nothing here writes, spawns or runs project code.
 */
import { readFile } from "node:fs/promises"
import { join, relative } from "node:path"
import { makeAst } from "../../structure/extract/ast"
import { Project } from "../../structure/extract/resolve"
import type { ExtractorFs } from "../../structure/extract/types"
import { toPosix } from "../../structure/extract/walk"
import { detectApps } from "./detect"
import { fingerprintOf, listScanFiles } from "./files"
import { SCAN_DEFAULT_BUDGET, type AppRoot, type ScanContext, type ScanOptions, type TS } from "./types"

async function loadTypescript(injected?: TS): Promise<TS | null> {
  if (injected) return injected
  try {
    const mod = (await import("typescript")) as unknown as TS & { default?: TS }
    const ts = mod.default && typeof mod.default.createSourceFile === "function" ? mod.default : mod
    return typeof ts.createSourceFile === "function" ? ts : null
  } catch {
    return null
  }
}

const scriptKindOf = (ts: TS, rel: string) =>
  /\.(js|mjs|cjs)$/.test(rel) ? ts.ScriptKind.JS : rel.endsWith(".jsx") ? ts.ScriptKind.JSX : rel.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

export async function createScanContext(root: string, options: ScanOptions = {}): Promise<ScanContext> {
  const now = options.now ?? Date.now
  const started = now()
  const budget = { ...SCAN_DEFAULT_BUDGET, ...options.budget }
  const expired = () => now() - started >= budget.budgetMs
  const reasons: string[] = []
  const warn = (message: string) => { if (reasons.length < 8 && !reasons.includes(message)) reasons.push(message.slice(0, 280)) }

  const listing = await listScanFiles(root, budget, expired, options.excludeDirs)
  let truncated = false
  if (listing.expired) { truncated = true; warn(`The time budget (${budget.budgetMs} ms) ran out while listing files`) }
  if (listing.listCapped) { truncated = true; warn("More than 60000 files: only the first 60000 were listed") }
  if (listing.skipped > 0) { truncated = true; warn(`${listing.skipped} source or style files beyond the limit of ${budget.maxFiles} were not read (shallowest files first)`) }

  const texts = new Map<string, string>()
  let bytes = 0
  let skippedBySize = 0
  let readFiles = 0
  for (const f of listing.files) {
    if (f.kind === "page") continue
    if (expired()) { truncated = true; warn(`The time budget (${budget.budgetMs} ms) ran out after reading ${readFiles} files`); break }
    if (f.size > budget.maxFileBytes) { skippedBySize++; continue }
    if (bytes + f.size > budget.maxTotalBytes) { truncated = true; warn(`The size budget (${Math.round(budget.maxTotalBytes / 1_000_000)} MB) ran out after reading ${readFiles} files`); break }
    try {
      texts.set(f.path, await readFile(f.abs, "utf8"))
      bytes += f.size
      readFiles++
    } catch { /* unreadable: skipped */ }
    if (readFiles % 50 === 0) await tick()
  }
  if (skippedBySize > 0) { truncated = true; warn(`${skippedBySize} file${skippedBySize === 1 ? "" : "s"} larger than ${Math.round(budget.maxFileBytes / 1000)} KB were not read`) }

  const ts = await loadTypescript(options.ts)
  if (!ts) warn("TypeScript could not be loaded: react-router routes, components and call bindings were not read")
  const ast = ts ? makeAst(ts) : null
  const sources = new Map<string, import("typescript").SourceFile>()
  let project: Project | null = null
  const absOf = (rel: string) => toPosix(join(root, rel))
  if (ts && ast) {
    const memoryFs: ExtractorFs = {
      listFiles: async () => [],
      readFile: async (abs) => {
        const rel = toPosix(relative(root, abs))
        const t = texts.get(rel)
        if (t !== undefined) return t
        return readFile(abs, "utf8")
      },
    }
    project = new Project(ts, ast, root, memoryFs)
    let parsed = 0
    for (const f of listing.files) {
      if (f.kind !== "source") continue
      const text = texts.get(f.path)
      if (text === undefined) continue
      if (expired()) { truncated = true; warn(`The time budget (${budget.budgetMs} ms) ran out after parsing ${parsed} files`); break }
      const sf = ts.createSourceFile(absOf(f.path), text, ts.ScriptTarget.Latest, true, scriptKindOf(ts, f.path))
      sources.set(f.path, sf)
      project.addFile(join(root, f.path), sf)
      parsed++
      if (parsed % 40 === 0) await tick()
    }
    await project.loadConfigs(
      listing.files.filter((f) => f.kind === "package").map((f) => f.abs),
      listing.files.filter((f) => f.kind === "tsconfig").map((f) => f.abs),
    )
  }

  const apps = detectApps({ files: listing.files, text: (rel) => texts.get(rel), manifestApps: options.manifestApps })
  const appByDepth = [...apps].sort((a, b) => b.dir.length - a.dir.length)
  const appOf = (rel: string): AppRoot | undefined => appByDepth.find((a) => a.dir === "" || rel === a.dir || rel.startsWith(`${a.dir}/`))

  return {
    root, ts, ast, project, budget, files: listing.files, apps,
    text: (rel) => texts.get(rel),
    sourceFile: (rel) => sources.get(rel),
    appOf,
    resolveImport(fromRel, spec) {
      if (!project) return null
      const abs = project.resolveImport(absOf(fromRel), spec)
      if (!abs) return null
      const rel = toPosix(relative(root, abs))
      return rel.startsWith("..") ? null : rel
    },
    expired,
    warn,
    coverage: { filesScanned: readFiles, filesSkipped: listing.skipped + skippedBySize, truncated, reasons },
    fingerprint: fingerprintOf(listing.files),
  }
}

