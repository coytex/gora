/**
 * Bundle analysis shared by the Vite plugin (which writes bundle-report.json and the service worker's shell list),
 * scripts/web-size-report.mjs (prints it, enforces the budget) and the tests.
 *
 * "Critical" = what the browser must load before the app draws: the entry chunk, the chunks the entry imports dynamically
 * at boot (src/web/main.tsx awaits ../renderer/main and ../renderer/lib/trpc), the chunk holding the renderer's App
 * (src/renderer/main.tsx loads it with import("./App")) and everything those import statically.
 * Heavy, rarely used packages must never be in that set; they load when their panel opens.
 */

export interface ChunkInfo {
  file: string
  isEntry: boolean
  imports: string[]
  dynamicImports: string[]
  /** The chunk contains a boot module (see BOOT_MODULE_SUFFIXES): it loads before the first paint. */
  boot?: boolean
  /** CSS files the chunk pulls in. */
  css: string[]
  bytes: number
  /** Brotli size; only computed for critical chunks (0 elsewhere). */
  brotli: number
  /** Rendered bytes per package (or src/renderer, src/web, other). */
  packages: Record<string, number>
}

/** Modules the renderer loads with a dynamic import at boot; their chunks are first-load even though they are "dynamic". */
export const BOOT_MODULE_SUFFIXES = ["/src/renderer/App.tsx", "/src/renderer/features/diary/document-lifecycle.ts"] as const

/** Packages that must stay out of the first load. A match inside a critical chunk fails the budget. */
export const HEAVY_PACKAGES = ["monaco-editor", "@monaco-editor/react", "@xterm/xterm", "@xterm/addon-webgl", "mermaid", "cytoscape"] as const

/** Brotli budget for the critical set, in bytes (measured 1.60 MB on 2026-12-04, brotli level 6; the app chunk is two thirds of it; the plan target for the shell was 1.5 MB). */
export const CRITICAL_BROTLI_BUDGET = 1_700_000

export function criticalFiles(chunks: ChunkInfo[]): Set<string> {
  const byFile = new Map(chunks.map((chunk) => [chunk.file, chunk]))
  const seen = new Set<string>()
  const visit = (file: string): void => {
    if (seen.has(file)) return
    const chunk = byFile.get(file)
    if (!chunk) return
    seen.add(file)
    for (const next of chunk.imports) visit(next)
  }
  for (const entry of chunks.filter((chunk) => chunk.isEntry)) {
    visit(entry.file)
    for (const next of entry.dynamicImports) visit(next)
  }
  for (const chunk of chunks.filter((candidate) => candidate.boot)) visit(chunk.file)
  return seen
}

export interface BundleAnalysis {
  chunkCount: number
  totalRaw: number
  criticalRaw: number
  criticalBrotli: number
  critical: Array<{ file: string; bytes: number; brotli: number }>
  criticalCss: string[]
  heavyInCritical: Array<{ file: string; package: string; bytes: number }>
  largestLazy: Array<{ file: string; bytes: number; packages: string[] }>
}

export function analyzeBundle(chunks: ChunkInfo[]): BundleAnalysis {
  const critical = criticalFiles(chunks)
  const inCritical = chunks.filter((chunk) => critical.has(chunk.file))
  const heavyInCritical: BundleAnalysis["heavyInCritical"] = []
  for (const chunk of inCritical) {
    for (const [name, bytes] of Object.entries(chunk.packages)) {
      if ((HEAVY_PACKAGES as readonly string[]).includes(name)) heavyInCritical.push({ file: chunk.file, package: name, bytes })
    }
  }
  const lazy = chunks.filter((chunk) => !critical.has(chunk.file)).sort((a, b) => b.bytes - a.bytes)
  return {
    chunkCount: chunks.length,
    totalRaw: chunks.reduce((sum, chunk) => sum + chunk.bytes, 0),
    criticalRaw: inCritical.reduce((sum, chunk) => sum + chunk.bytes, 0),
    criticalBrotli: inCritical.reduce((sum, chunk) => sum + chunk.brotli, 0),
    critical: inCritical.map((chunk) => ({ file: chunk.file, bytes: chunk.bytes, brotli: chunk.brotli })).sort((a, b) => b.bytes - a.bytes),
    criticalCss: [...new Set(inCritical.flatMap((chunk) => chunk.css))],
    heavyInCritical,
    largestLazy: lazy.slice(0, 12).map((chunk) => ({
      file: chunk.file,
      bytes: chunk.bytes,
      packages: Object.entries(chunk.packages)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([name]) => name),
    })),
  }
}

/** Budget verdict: the list of violations, empty when the build is within budget. */
export function budgetViolations(analysis: BundleAnalysis, budget: number = CRITICAL_BROTLI_BUDGET): string[] {
  const violations: string[] = []
  if (analysis.criticalBrotli > budget) violations.push(`critical set is ${analysis.criticalBrotli} B brotli, budget ${budget} B`)
  for (const heavy of analysis.heavyInCritical) violations.push(`${heavy.package} is in the first-load chunk ${heavy.file} (${heavy.bytes} B)`)
  return violations
}
