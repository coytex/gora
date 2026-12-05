/**
 * A light import graph over the working tree (JS/TS through the structure resolver, Python by module path). It only
 * ever NARROWS the inputs of a check that asked for `deps: auto`; whatever it cannot read (a dynamic import, an
 * unresolvable specifier) marks the file `opaque`, and an opaque file pulls in every code file of its folder.
 * Nothing is executed. Limits: 5000 files and 8 seconds, then the caller falls back to the declared inputs.
 */
import { readFile } from "node:fs/promises"
import { join, posix } from "node:path"
import { Project } from "../structure/extract/resolve"
import type { Ast } from "../structure/extract/ast"
import type { ExtractorFs, TS } from "../structure/extract/types"
import { sha } from "./command"

export const GRAPH_MAX_FILES = 5000
export const GRAPH_MAX_MS = 8_000
const JS = /\.(?:[cm]?[jt]sx?)$/
const PY = /\.py$/

export interface ImportGraph {
  /** file → files it imports (root-relative posix). */
  edges: Map<string, Set<string>>
  opaque: Set<string>
  /** Files with a relative or alias import the resolver could not place: they may import anything, so the graph is not complete. */
  unresolved: Set<string>
  truncated: boolean
  codeFiles: Set<string>
}

export const isCodeFile = (path: string): boolean => JS.test(path) || PY.test(path)

/** Static specifiers of a JS/TS source; `dynamic` is true for an import()/require() with a non-literal argument. */
export function jsSpecifiers(text: string): { specs: string[]; dynamic: boolean } {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1")
  const specs = new Set<string>()
  let dynamic = false
  for (const re of [
    /\b(?:import|export)\s+(?:type\s+)?(?:[\w*${}\s,]+?\s+from\s+)?["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
    // test doubles, resolve and URL forms load files without an import statement
    /\b(?:jest|vi)\.(?:mock|doMock|requireActual|importActual|unmock)\s*\(\s*["']([^"']+)["']/g,
    /\brequire\.resolve\s*\(\s*["']([^"']+)["']/g,
    /\bnew\s+URL\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*,\s*import\.meta\.url/g,
  ]) for (const m of code.matchAll(re)) specs.add(m[1]!)
  if (/\bimport\.meta\.glob(?:Eager)?\s*\(|\brequire\.context\s*\(/.test(code)) dynamic = true
  for (const m of code.matchAll(/\b(?:import|require)\s*\(\s*([^"'\s)][^)]*)\)/g)) if (!/^["'`]/.test(m[1]!.trim()) || m[1]!.includes("${")) dynamic = true
  for (const m of code.matchAll(/\b(?:import|require)\s*\(\s*`[^`]*\$\{/g)) { void m; dynamic = true }
  return { specs: [...specs], dynamic }
}

/** Python imports as module paths: `from a.b import c` → a.b, `import x, y` → x, y; relative ones keep their dots. */
export function pySpecifiers(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.matchAll(/^[ \t]*from\s+(\.*[\w.]*)\s+import\s+([\w*, ()\\\n]+)/gm)) {
    const base = m[1]!
    out.add(base)
    for (const name of m[2]!.replace(/[()\\\n]/g, " ").split(",").map((s) => s.trim().split(/\s+as\s+/)[0]!.trim()).filter((s) => /^\w+$/.test(s))) out.add(base.endsWith(".") ? `${base}${name}` : `${base}.${name}`)
  }
  for (const m of text.matchAll(/^[ \t]*import\s+([\w., \t]+)/gm)) for (const name of m[1]!.split(",")) out.add(name.trim().split(/\s+as\s+/)[0]!.trim())
  return [...out].filter(Boolean)
}

function resolvePython(from: string, spec: string, files: Set<string>): string | null {
  let base: string
  if (spec.startsWith(".")) {
    const dots = /^\.+/.exec(spec)![0].length
    let dir = posix.dirname(from)
    for (let i = 1; i < dots; i += 1) dir = posix.dirname(dir)
    base = posix.join(dir, spec.slice(dots).replace(/\./g, "/"))
  } else base = spec.replace(/\./g, "/")
  for (const candidate of [`${base}.py`, `${base}/__init__.py`, `src/${base}.py`, `src/${base}/__init__.py`]) if (files.has(candidate)) return candidate
  return null
}

/** JSON with comments and trailing commas (tsconfig): comments are cut outside strings only, so an alias key and a glob that contain slash-star survive. */
export function stripJsonc(text: string): string {
  let out = ""
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    if (ch === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1
      out += text.slice(i, j + 1)
      i = j + 1
    } else if (ch === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i += 1 }
    else if (ch === "/" && text[i + 1] === "*") { const end = text.indexOf("*/", i + 2); i = end < 0 ? text.length : end + 2 }
    else { out += ch; i += 1 }
  }
  // trailing commas, again outside strings
  let result = ""
  i = 0
  while (i < out.length) {
    const ch = out[i]!
    if (ch === '"') {
      let j = i + 1
      while (j < out.length && out[j] !== '"') j += out[j] === "\\" ? 2 : 1
      result += out.slice(i, j + 1)
      i = j + 1
    } else if (ch === ",") {
      let j = i + 1
      while (j < out.length && /\s/.test(out[j]!)) j += 1
      if (out[j] === "}" || out[j] === "]") i += 1
      else { result += ch; i += 1 }
    } else { result += ch; i += 1 }
  }
  return result
}

const tsShim = {
  parseConfigFileTextToJson: (_name: string, text: string) => {
    try { return { config: JSON.parse(stripJsonc(text)) } } catch { return { config: {} } }
  },
} as unknown as TS

const graphMemo = new Map<string, ImportGraph>()

export async function buildImportGraph(root: string, blobs: Map<string, string>, options: { now?: () => number; read?: (abs: string) => Promise<string> } = {}): Promise<ImportGraph> {
  const now = options.now ?? Date.now
  const read = options.read ?? ((abs: string) => readFile(abs, "utf8"))
  const code = [...blobs.keys()].filter(isCodeFile).sort()
  const key = `${root}|${sha(code.map((p) => `${p}\0${blobs.get(p)}`).join("\n"), 20)}`
  const memo = graphMemo.get(key)
  if (memo) return memo
  const graph: ImportGraph = { edges: new Map(), opaque: new Set(), unresolved: new Set(), truncated: code.length > GRAPH_MAX_FILES, codeFiles: new Set(code) }
  const files = code.slice(0, GRAPH_MAX_FILES)
  const deadline = now() + GRAPH_MAX_MS
  const absOf = (rel: string) => join(root, rel)
  const fs: ExtractorFs = { listFiles: async () => [], readFile: read }
  const project = new Project(tsShim, {} as Ast, root, fs)
  for (const rel of files) project.addFile(absOf(rel), {} as never)
  await project.loadConfigs(
    [...blobs.keys()].filter((p) => posix.basename(p) === "package.json").map(absOf),
    [...blobs.keys()].filter((p) => posix.basename(p) === "tsconfig.json").map(absOf),
  )
  const pySet = new Set(files.filter((p) => PY.test(p)))
  const rel = (abs: string) => posix.relative(root.split("\\").join("/"), abs)
  for (const file of files) {
    if (now() > deadline) { graph.truncated = true; break }
    let text: string
    try { text = await read(absOf(file)) } catch { graph.opaque.add(file); continue }
    const edges = new Set<string>()
    if (JS.test(file)) {
      const { specs, dynamic } = jsSpecifiers(text)
      if (dynamic) graph.opaque.add(file)
      for (const spec of specs) {
        const hit = project.resolveImport(absOf(file), spec)
        if (hit) { const r = rel(hit); if (graph.codeFiles.has(r)) edges.add(r) }
        else if ((spec.startsWith(".") || spec.startsWith("@/") || spec.startsWith("~/") || spec.startsWith("#")) && !/\.(?:css|scss|sass|less|json|svg|png|jpe?g|gif|webp|md|txt|html|ico|woff2?|yaml|yml|sql|wasm)(?:\?.*)?$/i.test(spec)) graph.unresolved.add(file)
      }
    } else {
      for (const spec of pySpecifiers(text)) {
        const hit = resolvePython(file, spec, pySet)
        if (hit) edges.add(hit)
      }
    }
    graph.edges.set(file, edges)
  }
  if (graphMemo.size > 8) graphMemo.clear()
  graphMemo.set(key, graph)
  return graph
}

/** Every code file reachable from the entries (themselves included); opaque files add their folder's code files. */
export function closure(graph: ImportGraph, entries: Iterable<string>): Set<string> {
  const seen = new Set<string>()
  const stack = [...entries]
  while (stack.length) {
    const file = stack.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    for (const next of graph.edges.get(file) ?? []) stack.push(next)
    // an import that could not be placed may have meant any source file: widen to the whole source root
    if (graph.unresolved.has(file)) { for (const other of graph.codeFiles) if (!seen.has(other)) stack.push(other) }
    else if (graph.opaque.has(file)) {
      const dir = posix.dirname(file)
      for (const other of graph.codeFiles) if (posix.dirname(other) === dir && !seen.has(other)) stack.push(other)
    }
  }
  return seen
}

/** Files that import (transitively) any of the given files. */
export function dependents(graph: ImportGraph, targets: Iterable<string>): Set<string> {
  const reverse = new Map<string, string[]>()
  for (const [from, tos] of graph.edges) for (const to of tos) { const list = reverse.get(to); if (list) list.push(from); else reverse.set(to, [from]) }
  const seen = new Set<string>()
  const stack = [...targets]
  while (stack.length) {
    const file = stack.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    for (const from of reverse.get(file) ?? []) stack.push(from)
  }
  return seen
}

