/**
 * The import graph of the scanned sources: file -> the files it imports (static imports, `export ... from`, dynamic `import()` and
 * `require()`), resolved by the structure extractor's module resolver. Cycles are safe (visited sets) and every walk is depth bounded.
 */
import type * as T from "typescript"
import type { ScanContext } from "./types"

export interface ImportGraph {
  /** file -> files it imports (root-relative, deduped, sorted). */
  imports: ReadonlyMap<string, readonly string[]>
  /** file -> files that import it. */
  importers: ReadonlyMap<string, readonly string[]>
}

export const EMPTY_GRAPH: ImportGraph = { imports: new Map(), importers: new Map() }

/** Module specifiers a source file loads: `import x from`, `import "x"`, `export * from`, `import("x")`, `require("x")`. */
export function moduleSpecs(ctx: ScanContext, sf: T.SourceFile): string[] {
  const ts = ctx.ts
  if (!ts) return []
  const out = new Set<string>()
  const visit = (node: T.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) out.add(node.moduleSpecifier.text)
    else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const arg = node.arguments[0]!
      const specLike = ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)
      if (specLike && node.expression.kind === ts.SyntaxKind.ImportKeyword) out.add((arg as T.StringLiteral).text)
      else if (specLike && ts.isIdentifier(node.expression) && node.expression.text === "require") out.add((arg as T.StringLiteral).text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return [...out]
}

export function buildImportGraph(ctx: ScanContext): ImportGraph {
  const imports = new Map<string, string[]>()
  const importers = new Map<string, Set<string>>()
  if (!ctx.ts) return EMPTY_GRAPH
  for (const f of ctx.files) {
    if (f.kind !== "source") continue
    const sf = ctx.sourceFile(f.path)
    if (!sf) continue
    const targets = new Set<string>()
    for (const spec of moduleSpecs(ctx, sf)) {
      const rel = ctx.resolveImport(f.path, spec)
      if (rel && rel !== f.path) targets.add(rel)
    }
    imports.set(f.path, [...targets].sort())
    for (const t of targets) {
      const set = importers.get(t) ?? new Set<string>()
      set.add(f.path)
      importers.set(t, set)
    }
  }
  return { imports, importers: new Map([...importers].map(([k, v]) => [k, [...v].sort()])) }
}

/** Files reachable from `start` (itself included) through imports, at most `maxDepth` hops, at most `maxFiles` files. Breadth first, cycle safe. */
export function reachable(graph: ImportGraph, start: string, maxDepth = 6, maxFiles = 400): Map<string, number> {
  const depth = new Map<string, number>([[start, 0]])
  let frontier = [start]
  for (let d = 1; d <= maxDepth && frontier.length && depth.size < maxFiles; d++) {
    const next: string[] = []
    for (const file of frontier) {
      for (const t of graph.imports.get(file) ?? []) {
        if (depth.has(t)) continue
        depth.set(t, d)
        next.push(t)
        if (depth.size >= maxFiles) break
      }
      if (depth.size >= maxFiles) break
    }
    frontier = next
  }
  return depth
}
