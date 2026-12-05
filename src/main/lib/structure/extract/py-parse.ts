/**
 * Line/regex based Python reading shared by the Flask, FastAPI and SQLAlchemy adapters. No Python runtime and no AST:
 * it finds decorators, function and class blocks, router variables, registrations and imports, which is what the adapters need.
 */

export interface PyFunc {
  name: string
  /** 1-based line of the `def`. */
  line: number
  indent: number
  /** 0-based inclusive range of body lines in `PyFile.lines`. */
  bodyFrom: number
  bodyTo: number
  /** First line of the docstring, when there is one. */
  doc?: string
}

export interface PyClass { name: string; line: number; indent: number; bodyFrom: number; bodyTo: number }

export interface PyDecorator {
  /** Full dotted name, e.g. `bp.route`. */
  full: string
  /** Everything before the last dot (`bp`), empty for a plain name. */
  target: string
  name: string
  /** The raw argument text between the parentheses ("" when there are none). */
  args: string
  /** 1-based line of the `@`. */
  line: number
  endLine: number
  indent: number
}

export type PyCtor = "Flask" | "Blueprint" | "FastAPI" | "APIRouter"
export interface PyVar { name: string; ctor: PyCtor; prefix: string | null; line: number; file: string }
export interface PyReg { parent: string; child: string; prefix: string | null; line: number; kind: "register_blueprint" | "include_router" }
export interface PyCall { target: string; args: string; line: number }
export interface PyImport { module: string; name?: string }

export interface PyFile {
  rel: string
  text: string
  lines: string[]
  consts: Map<string, string>
  vars: Map<string, PyVar>
  regs: PyReg[]
  rules: PyCall[]
  imports: Map<string, PyImport>
  decorators: PyDecorator[]
  funcs(): PyFunc[]
  classes(): PyClass[]
}

const MAX_SCAN = 40_000

/** Index of the bracket that closes the one at `open`; -1 when not found. Strings, triple quotes and comments are skipped. */
export function matchBracket(text: string, open: number): number {
  let depth = 0
  const end = Math.min(text.length, open + MAX_SCAN)
  for (let i = open; i < end; i++) {
    const c = text[i]!
    if (c === "#") { while (i < end && text[i] !== "\n") i++; continue }
    if (c === "'" || c === '"') {
      const triple = text.startsWith(c.repeat(3), i)
      const q = triple ? c.repeat(3) : c
      i += q.length
      while (i < end && !text.startsWith(q, i)) { if (text[i] === "\\") i++; else if (!triple && text[i] === "\n") break; i++ }
      i += q.length - 1
      continue
    }
    if (c === "(" || c === "[" || c === "{") depth++
    else if (c === ")" || c === "]" || c === "}") { depth--; if (depth === 0) return i }
  }
  return -1
}

/** Splits at `sep` outside brackets and strings. */
export function splitTop(s: string, sep = ","): string[] {
  const out: string[] = []
  let depth = 0, start = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (c === "'" || c === '"') {
      const triple = s.startsWith(c.repeat(3), i)
      const q = triple ? c.repeat(3) : c
      i += q.length
      while (i < s.length && !s.startsWith(q, i)) { if (s[i] === "\\") i++; i++ }
      i += q.length - 1
    } else if (c === "(" || c === "[" || c === "{") depth++
    else if (c === ")" || c === "]" || c === "}") depth--
    else if (c === sep && depth === 0) { out.push(s.slice(start, i)); start = i + 1 }
  }
  out.push(s.slice(start))
  return out.map((p) => p.trim()).filter(Boolean)
}

export interface PyArgs { pos: string[]; kw: Map<string, string> }
export function splitArgs(args: string): PyArgs {
  const pos: string[] = []
  const kw = new Map<string, string>()
  for (const part of splitTop(args)) {
    const m = /^([A-Za-z_]\w*)\s*=(?!=)\s*([\s\S]*)$/.exec(part)
    if (m) kw.set(m[1]!, m[2]!.trim())
    else if (!part.startsWith("*")) pos.push(part)
  }
  return { pos, kw }
}

const STR = /^(?:[rRuUbB]|[fF][rR]?|[rR][fF])?("""|'''|"|')([\s\S]*)\1$/
export function unquote(expr: string): string | null {
  const m = STR.exec(expr.trim())
  if (!m) return null
  const q = m[1]!
  const inner = m[2]!
  if (q.length === 1 && new RegExp(`(^|[^\\\\])${q}`).test(inner)) return null
  return inner
}

/** A string literal, a module constant or `+` of those; null when it cannot be resolved. */
export function resolveStr(expr: string | undefined, consts: ReadonlyMap<string, string>): string | null {
  if (expr === undefined) return null
  const parts = splitTop(expr, "+")
  if (parts.length === 0) return null
  let out = ""
  for (const p of parts) {
    const lit = unquote(p)
    if (lit !== null) { out += lit; continue }
    const c = /^[A-Za-z_]\w*$/.test(p) ? consts.get(p) : undefined
    if (c === undefined) return null
    out += c
  }
  return out
}

/** `["GET", "POST"]` / `("GET",)` -> upper-case names; null when the expression is not a literal list. */
export function readStringList(expr: string | undefined, consts: ReadonlyMap<string, string>): string[] | null {
  if (!expr) return null
  const m = /^[[(]([\s\S]*)[\])]$/.exec(expr.trim())
  if (!m) return null
  const out: string[] = []
  for (const part of splitTop(m[1]!)) {
    const s = resolveStr(part, consts)
    if (s === null) return null
    out.push(s.toUpperCase())
  }
  return out
}

const indentOf = (line: string) => {
  let n = 0
  for (const ch of line) { if (ch === " ") n++; else if (ch === "\t") n += 4; else break }
  return n
}

function blockEnd(lines: string[], headerEnd: number, indent: number): number {
  let last = headerEnd
  for (let k = headerEnd + 1; k < lines.length; k++) {
    const l = lines[k]!
    if (l.trim() === "") continue
    if (indentOf(l) > indent) last = k
    else break
  }
  return last
}

function headerEndOf(lines: string[], from: number): number {
  let acc = ""
  for (let j = from; j < Math.min(lines.length, from + 40); j++) {
    acc += lines[j]!.replace(/#.*$/, "") + "\n"
    let depth = 0
    for (const ch of acc) { if (ch === "(" || ch === "[" || ch === "{") depth++; else if (ch === ")" || ch === "]" || ch === "}") depth-- }
    if (depth <= 0 && /\)\s*(?:->[^:]*)?:|^\s*class\s+\w+\s*:/.test(acc)) return j
  }
  return from
}

function docOf(lines: string[], from: number, to: number): string | undefined {
  const chunk = lines.slice(from, Math.min(to + 1, from + 12)).join("\n").trimStart()
  const m = /^[rRuUbB]{0,2}(?:"""|''')([\s\S]*?)(?:"""|''')/.exec(chunk) ?? /^[rRuUbB]{0,2}(?:"([^"\n]*)"|'([^'\n]*)')/.exec(chunk)
  if (!m) return undefined
  const first = (m[1] ?? m[2] ?? "").split("\n").map((s) => s.trim()).find(Boolean)
  return first ? first.slice(0, 200) : undefined
}

const CTORS = "Flask|Blueprint|FastAPI|APIRouter"

export function parsePy(rel: string, text: string): PyFile {
  const lines = text.split("\n")
  const starts: number[] = []
  let off = 0
  for (const l of lines) { starts.push(off); off += l.length + 1 }
  const lineOf = (offset: number) => {
    let lo = 0, hi = starts.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid]! <= offset) lo = mid; else hi = mid - 1 }
    return lo + 1
  }

  const consts = new Map<string, string>()
  const vars = new Map<string, PyVar>()
  const regs: PyReg[] = []
  const rules: PyCall[] = []
  const imports = new Map<string, PyImport>()
  const decorators: PyDecorator[] = []

  for (const line of lines) {
    const m = /^([A-Za-z_]\w*)\s*(?::\s*\w+\s*)?=\s*(.+?)\s*(?:#.*)?$/.exec(line)
    if (m && m[1] && /^[A-Z_][A-Z0-9_]*$/.test(m[1])) { const v = resolveStr(m[2], consts); if (v !== null) consts.set(m[1], v) }
  }

  const callArgs = (open: number) => { const close = matchBracket(text, open); return close < 0 ? null : text.slice(open + 1, close) }

  for (const m of text.matchAll(new RegExp(`^[ \\t]*([A-Za-z_]\\w*)\\s*(?::[^=\\n]+)?=\\s*(?:[A-Za-z_]\\w*\\.)*(${CTORS})\\s*\\(`, "gm"))) {
    const args = callArgs(m.index! + m[0].length - 1)
    if (args === null) continue
    const a = splitArgs(args)
    const ctor = m[2] as PyCtor
    const prefix = resolveStr(a.kw.get(ctor === "Blueprint" ? "url_prefix" : "prefix"), consts)
    vars.set(m[1]!, { name: m[1]!, ctor, prefix, line: lineOf(m.index!), file: rel })
  }

  for (const m of text.matchAll(/([A-Za-z_][\w.]*)\.(register_blueprint|include_router|add_url_rule)\s*\(/g)) {
    const args = callArgs(m.index! + m[0].length - 1)
    if (args === null) continue
    const line = lineOf(m.index!)
    if (m[2] === "add_url_rule") { rules.push({ target: m[1]!, args, line }); continue }
    const a = splitArgs(args)
    const child = a.pos[0] ?? a.kw.get("blueprint") ?? a.kw.get("router")
    if (!child) continue
    const prefix = resolveStr(a.kw.get(m[2] === "register_blueprint" ? "url_prefix" : "prefix"), consts)
    regs.push({ parent: m[1]!, child, prefix, line, kind: m[2] as PyReg["kind"] })
  }

  for (const m of text.matchAll(/^[ \t]*from\s+(\.*[\w.]*)\s+import\s+(\([^)]*\)|[^\n]+)/gm)) {
    for (const part of m[2]!.replace(/[()]/g, " ").replace(/#.*$/gm, "").split(",")) {
      const im = /^\s*([\w]+)(?:\s+as\s+(\w+))?\s*$/.exec(part)
      if (im) imports.set(im[2] ?? im[1]!, { module: m[1]!, name: im[1]! })
    }
  }
  for (const m of text.matchAll(/^[ \t]*import\s+([\w.]+)(?:\s+as\s+(\w+))?/gm)) imports.set(m[2] ?? m[1]!.split(".")[0]!, { module: m[2] ? m[1]! : m[1]!.split(".")[0]! })

  for (const m of text.matchAll(/^([ \t]*)@([A-Za-z_][\w.]*)([ \t]*\()?/gm)) {
    const start = m.index!
    let args = "", end = start + m[0].length
    if (m[3]) {
      const close = matchBracket(text, start + m[0].length - 1)
      if (close < 0) continue
      args = text.slice(start + m[0].length, close)
      end = close
    }
    const full = m[2]!
    const dot = full.lastIndexOf(".")
    decorators.push({
      full, target: dot < 0 ? "" : full.slice(0, dot), name: dot < 0 ? full : full.slice(dot + 1), args,
      line: lineOf(start), endLine: lineOf(end), indent: indentOf(m[1]!),
    })
  }

  let funcs: PyFunc[] | null = null
  let classes: PyClass[] | null = null
  return {
    rel, text, lines, consts, vars, regs, rules, imports, decorators,
    funcs() {
      if (funcs) return funcs
      funcs = []
      for (let i = 0; i < lines.length; i++) {
        const m = /^(\s*)(?:async\s+)?def\s+(\w+)\s*\(/.exec(lines[i]!)
        if (!m) continue
        const indent = indentOf(m[1]!)
        const he = headerEndOf(lines, i)
        const to = blockEnd(lines, he, indent)
        funcs.push({ name: m[2]!, line: i + 1, indent, bodyFrom: he + 1, bodyTo: to, doc: docOf(lines, he + 1, to) })
      }
      return funcs
    },
    classes() {
      if (classes) return classes
      classes = []
      for (let i = 0; i < lines.length; i++) {
        const m = /^(\s*)class\s+(\w+)\b/.exec(lines[i]!)
        if (!m) continue
        const indent = indentOf(m[1]!)
        const he = headerEndOf(lines, i)
        classes.push({ name: m[2]!, line: i + 1, indent, bodyFrom: he + 1, bodyTo: blockEnd(lines, he, indent) })
      }
      return classes
    },
  }
}

/** The function a decorator decorates: the next `def` when only decorators, comments and argument continuations lie between. */
export function funcOfDecorator(file: PyFile, d: PyDecorator): PyFunc | null {
  const next = file.funcs().find((f) => f.line > d.endLine)
  if (!next || next.line - d.endLine > 40) return null
  for (let i = d.endLine; i < next.line - 1; i++) {
    const l = file.lines[i]!
    const t = l.trim()
    if (t === "" || t.startsWith("#") || t.startsWith("@") || t.startsWith(")")) continue
    if (indentOf(l) <= d.indent) return null
  }
  return next
}

/** Other decorators of the same function (middleware-like names), by last identifier. */
export function siblingDecorators(file: PyFile, fn: PyFunc, exclude: PyDecorator): string[] {
  const out: string[] = []
  for (const d of file.decorators) {
    if (d === exclude || d.indent !== fn.indent || d.line >= fn.line || fn.line - d.line > 40) continue
    if (funcOfDecorator(file, d) === fn) out.push(d.name)
  }
  return out
}
