/** Router/blueprint variables across the files of a Python project: import resolution and the url prefix chain (shared by Flask and FastAPI). */
import { endpointKey, normalizePath, STRUCTURE_LIMITS, type CodeItem, type HttpMethod } from "../../../../shared/structure"
import type { PyFile, PyFunc, PyVar } from "./py-parse"

const MAX_VARIANTS = 6
const MAX_DEPTH = 8

export interface PyHandler { key: string; file: PyFile; fn: PyFunc }
export interface PyRoutes { items: CodeItem[]; handlers: PyHandler[] }

export interface RouteHit {
  file: PyFile
  /** The decorator or the add_url_rule call. */
  line: number
  fn: PyFunc | null
  methods: string[]
  path: string
  summary?: string
  middleware?: string[]
  prefixes: string[]
}

export const joinPath = (...parts: string[]) => parts.filter((p) => p !== "").map((p) => p.replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/")

export class PyRegistry {
  private defsByName = new Map<string, PyVar[]>()
  private edges = new Map<PyVar, { parent: PyVar | null; prefix: string | null; kind: "register_blueprint" | "include_router" }[]>()
  private fileByRel = new Map<string, PyFile>()

  constructor(readonly files: PyFile[]) {
    for (const f of files) {
      this.fileByRel.set(f.rel, f)
      for (const v of f.vars.values()) {
        const list = this.defsByName.get(v.name) ?? []
        list.push(v)
        this.defsByName.set(v.name, list)
      }
    }
    for (const f of files) {
      for (const r of f.regs) {
        const child = this.resolveVar(f, r.child)
        if (!child) continue
        const list = this.edges.get(child) ?? []
        list.push({ parent: this.resolveVar(f, r.parent), prefix: r.prefix, kind: r.kind })
        this.edges.set(child, list)
      }
    }
  }

  private filesOfModule(module: string): PyFile[] {
    const path = module.replace(/^\.+/, "").replace(/\./g, "/")
    if (!path) return []
    return this.files.filter((f) => f.rel === `${path}.py` || f.rel.endsWith(`/${path}.py`) || f.rel === `${path}/__init__.py` || f.rel.endsWith(`/${path}/__init__.py`))
  }

  private unique(name: string): PyVar | null {
    const list = this.defsByName.get(name)
    return list && list.length === 1 ? list[0]! : null
  }

  /** The Flask/Blueprint/FastAPI/APIRouter variable an expression such as `bp`, `auth.bp` or an imported alias refers to. */
  resolveVar(from: PyFile, expr: string): PyVar | null {
    const e = expr.trim()
    if (!/^[A-Za-z_][\w.]*$/.test(e)) return null
    const parts = e.split(".")
    const attr = parts[parts.length - 1]!
    if (parts.length === 1) {
      const local = from.vars.get(attr)
      if (local) return local
      const imp = from.imports.get(attr)
      const orig = imp?.name ?? attr
      if (imp?.module) for (const f of this.filesOfModule(imp.module)) { const v = f.vars.get(orig); if (v) return v }
      return this.unique(orig)
    }
    const head = parts[0]!
    const imp = from.imports.get(head)
    if (imp) {
      const module = imp.name ? `${imp.module}.${imp.name}` : imp.module
      const mods = parts.length > 2 ? [`${module}.${parts.slice(1, -1).join(".")}`] : [module]
      for (const m of mods) for (const f of this.filesOfModule(m)) { const v = f.vars.get(attr); if (v) return v }
    }
    return this.unique(attr)
  }

  /** Every url prefix the variable can be mounted under (own prefix, registration prefixes, parents). */
  prefixes(v: PyVar | null, seen = new Set<PyVar>(), depth = 0): string[] {
    if (!v) return [""]
    const own = v.prefix ?? ""
    const edges = this.edges.get(v)
    if (!edges || edges.length === 0 || seen.has(v) || depth > MAX_DEPTH) return [own]
    const next = new Set(seen).add(v)
    const out = new Set<string>()
    for (const e of edges) {
      const mid = e.kind === "include_router" ? joinPath(e.prefix ?? "", own) : e.prefix ?? own
      for (const p of e.parent ? this.prefixes(e.parent, next, depth + 1) : [""]) {
        out.add(joinPath(p, mid))
        if (out.size >= MAX_VARIANTS) return [...out]
      }
    }
    return [...out]
  }
}

/** Turns hits into endpoint items (one per method and prefix variant); the first hit for a key wins. */
export function emitRoutes(hits: RouteHit[]): PyRoutes {
  const items = new Map<string, CodeItem>()
  const handlers: PyHandler[] = []
  for (const h of hits) {
    for (const prefix of h.prefixes) {
      const path = normalizePath(joinPath(prefix, h.path))
      for (const m of h.methods) {
        if (!["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].includes(m)) continue
        const key = endpointKey(m, path)
        if (items.has(key)) continue
        const details: NonNullable<CodeItem["details"]> = {}
        if (h.middleware?.length) details.middleware = h.middleware.slice(0, STRUCTURE_LIMITS.middleware).map((n) => n.slice(0, 80))
        items.set(key, {
          key, kind: "endpoint", name: `${m} ${path}`.slice(0, STRUCTURE_LIMITS.name), method: m as HttpMethod, path: path.slice(0, STRUCTURE_LIMITS.path),
          ...(h.summary ? { summary: h.summary.slice(0, STRUCTURE_LIMITS.summary) } : {}),
          evidence: [{ file: h.file.rel, line: h.line, ...(h.fn ? { symbol: h.fn.name } : {}) }],
          confidence: "exact", origin: "extractor", details,
        })
        if (h.fn) handlers.push({ key, file: h.file, fn: h.fn })
      }
    }
  }
  return { items: [...items.values()], handlers }
}

