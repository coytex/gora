/**
 * Hand-written dispatchers: apps that route inside one catch-all handler (`app/api/[...slug]/route.ts` calling a function that
 * compares `segments[0]`, `path === "x/y"`, `request.method`...) have no route list to read. This walks such a function the way a
 * reader would, with a small symbolic state: every `if`, early-return guard and `switch` narrows what the path and the method
 * are, a call that passes the path or the method on is followed into the callee, and where a branch ends in a handler it
 * becomes an endpoint with the full path ({name} where a segment was bound to a variable) and the function it calls.
 * Nothing is run; whatever cannot be read is simply not reported, and the caller keeps the catch-all in that case.
 */
import type * as T from "typescript"
import type { ExtractCtx, FnLike, HandlerRef } from "./types"
import { toPosix } from "./walk"

const HTTP = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"])
const REQUEST_NAME = /^(req|request|ctx|context|event|c|r)$/
/** Calls that check or read things and never are "the handler" of a route. */
const NOT_A_HANDLER = /^(json|fail|ok|error|respond|response|send|redirect|require\w*|assert\w*|check\w*|ensure\w*|verify\w*|validate\w*|authori[sz]e\w*|authenticate\w*|rateLimit\w*|parse\w*|read\w*|decode\w*|encode\w*|log\w*|notify\w*|emit\w*|get[A-Z]\w*Ip|clientIp|isStaff|has[A-Z]\w*)$/
const MAX_ROUTES = 600
const MAX_STEPS = 60_000
const MAX_DEPTH = 5

type Space = "abs" | "rel"
type Binding =
  | { k: "method"; value?: string }
  | { k: "segs"; space: Space }
  | { k: "path"; space: Space; drop: string[] }
  | { k: "seg"; space: Space; index: number }
  | { k: "len"; space: Space }
  | { k: "match"; space: Space; drop: string[]; template: Template }
  /** Something computed from the path in a way that is not read (`const route = \`/api/${path}\``): a condition on it narrows the path in a way the state does not know. */
  | { k: "alias" }
  /** A variable that holds something else: it is not the path whatever its name says. */
  | { k: "other" }
  /** The `params` of a Next route: its `slug` is the rest of the path. */
  | { k: "params" }

/** A path shape: known literal segments and named parameters. */
type Template = { lit?: string; name?: string; /** `(rename|move)`: one of these words */ alts?: string[] }[]
const MAX_VARIANTS = 12
/** A template with alternatives written out: one template per way the path can read. */
export function expandTemplate(tpl: Template): Template[] {
  let out: Template[] = [[]]
  for (const part of tpl) {
    if (!part.alts) { out = out.map((t) => [...t, part]); continue }
    out = out.flatMap((t) => part.alts!.map((a) => [...t, { lit: a }])).slice(0, MAX_VARIANTS)
  }
  return out
}

interface PState {
  space: Space | null
  segs: Map<number, string>
  names: Map<number, string>
  /** Exact number of segments (a closed path), or null. */
  len: number | null
  /** At least this many segments (an open prefix). */
  min: number
  methods: string[] | null
  dead: boolean
  /** The code itself narrowed the method (not just the entry's own method). */
  methodCode: boolean
  /** How many constraints were applied (progress marker for leaf detection). */
  count: number
  /** A condition on a value computed from the path was passed: the state is only a prefix of what it stands for. */
  fuzzy: boolean
  /** Paths the code already answered above (an `if (path === "x") return` or `startsWith`): what follows never stands for them. */
  excl: Excl[]
}
/** `null` is any segment. */
interface Excl { space: Space; parts: (string | null)[]; open: boolean; /** A prefix written with a closing slash needs one more segment. */ more?: boolean }
type Applier = (s: PState) => void
type Alt = Applier[]
type Atom = { t: "atom"; apply: Applier; /** What holds when it is false, if that can be said. */ negate?: Applier }
type Cond =
  | { t: "and" | "or"; items: Cond[] }
  | { t: "not"; x: Cond }
  | Atom
  | { t: "unk" }

export interface DispatchRoute {
  method: string
  /** Full path, `{name}` for parameters. */
  path: string
  file: string
  node: T.Node
  symbol?: string
  handler: HandlerRef | null
  /** Read from a prefix with no length check: the path may be only the start of the real one. */
  inexact?: boolean
}
export interface DispatchEntry {
  fn: FnLike
  file: string
  /** The one method this entry answers (`export function GET`), or null when it answers several. */
  methods: string[] | null
  /** The methods the route allows at all (every export of a Next route); other methods found in the code are dropped. */
  allowed?: string[]
}
export interface DispatchResult { routes: DispatchRoute[]; steps: number; /** Routes whose branch never looks at the method (recorded as GET). */ anyMethod: number }

const newState = (): PState => ({ space: null, segs: new Map(), names: new Map(), len: null, min: 0, methods: null, dead: false, methodCode: false, count: 0, fuzzy: false, excl: [] })
const clone = (s: PState): PState => ({ ...s, segs: new Map(s.segs), names: new Map(s.names), methods: s.methods ? [...s.methods] : null, excl: [...s.excl] })
const cloneEnv = (e: Map<string, Binding>) => new Map(e)

export function reconstructDispatch(ctx: ExtractCtx, input: { entries: DispatchEntry[]; base: string }): DispatchResult {
  const { ts, ast, project } = ctx
  const routes: DispatchRoute[] = []
  const seen = new Set<string>()
  let steps = 0
  let anyMethod = 0
  const outOfBudget = () => steps > MAX_STEPS || routes.length >= MAX_ROUTES || ctx.expired()

  const isFnLike = (n: T.Node): n is FnLike => ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n)
  const fnSymbol = (fn: T.Node): string => {
    if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name && ts.isIdentifier(fn.name)) return fn.name.text
    const p = fn.parent
    return p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) ? p.name.text : ""
  }
  const lit = (node: T.Node | undefined): string | null => {
    if (!node) return null
    const v = project.constString(node)
    return v
  }
  const segmentsOf = (text: string): string[] => text.split("/").filter(Boolean)

  // ---------------- expressions -> bindings ----------------
  const guessIdent = (name: string): Binding | null => {
    if (/^(method|httpMethod|verb|reqMethod|requestMethod)$/.test(name)) return { k: "method" }
    if (/^(pathname|pathName|urlPath|requestPath|reqPath)$/.test(name)) return { k: "path", space: "abs", drop: [] }
    if (/^(segments|segs|pathSegments|pathParts|urlParts)$/.test(name)) return { k: "segs", space: "abs" }
    if (name === "params") return { k: "params" }
    return null
  }
  const regexTemplate = (node: T.Node | undefined, depth = 0): Template | null => {
    if (!node || depth > 3) return null
    const n = ast.unwrap(node)
    if (ts.isRegularExpressionLiteral(n)) return templateOfRegex(n.text)
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "RegExp") {
      const src = lit(n.arguments?.[0])
      return src === null ? null : templateOfRegex(`/${src}/`)
    }
    if (ts.isIdentifier(n)) {
      const d = project.resolveIdent(n, n.text)
      return d?.init ? regexTemplate(d.init, depth + 1) : null
    }
    return null
  }
  const bind = (node: T.Node | undefined, env: Map<string, Binding>, depth = 0): Binding | null => {
    if (!node || depth > 6) return null
    const n = ast.unwrap(node)
    if (ts.isIdentifier(n)) return env.get(n.text) ?? guessIdent(n.text)
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return HTTP.has(n.text) ? { k: "method", value: n.text } : null
    if (ts.isBinaryExpression(n) && (n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || n.operatorToken.kind === ts.SyntaxKind.BarBarToken)) return bind(n.left, env, depth + 1)
    if (ts.isConditionalExpression(n)) return bind(n.whenFalse, env, depth + 1) ?? bind(n.whenTrue, env, depth + 1)
    if (ts.isPropertyAccessExpression(n)) {
      const name = n.name.text
      if (name === "method") return { k: "method" }
      if (name === "pathname") return { k: "path", space: "abs", drop: [] }
      if (name === "params" && REQUEST_NAME.test(n.expression.getText())) return { k: "params" }
      if (name === "length") {
        const b = bind(n.expression, env, depth + 1)
        return b?.k === "segs" ? { k: "len", space: b.space } : null
      }
      if (/^(slug|slugs|path|segments)$/.test(name) && (bind(n.expression, env, depth + 1)?.k === "params" || /params/i.test(n.expression.getText()))) return { k: "segs", space: "rel" }
      return null
    }
    if (ts.isElementAccessExpression(n)) {
      const b = bind(n.expression, env, depth + 1)
      const idx = n.argumentExpression && ts.isNumericLiteral(ast.unwrap(n.argumentExpression)) ? Number((ast.unwrap(n.argumentExpression) as T.NumericLiteral).text) : null
      return b?.k === "segs" && idx !== null ? { k: "seg", space: b.space, index: idx } : null
    }
    if (ts.isCallExpression(n)) {
      const callee = ast.unwrap(n.expression)
      if (ts.isIdentifier(callee)) {
        if (/^(decodeURIComponent|decodeURI|String)$/.test(callee.text)) return bind(n.arguments[0], env, depth + 1)
        if (/segment|splitPath|pathParts|parsePath/i.test(callee.text)) {
          const b = bind(n.arguments[0], env, depth + 1)
          if (b?.k === "path" && b.drop.length === 0) return { k: "segs", space: b.space }
        }
        return null
      }
      if (!ts.isPropertyAccessExpression(callee)) return null
      const name = callee.name.text
      const recv = callee.expression
      if (name === "toUpperCase" || name === "toLowerCase" || name === "trim") return bind(recv, env, depth + 1)
      if (name === "exec" || name === "test" || name === "match") return null
      const rb = bind(recv, env, depth + 1)
      if (rb?.k === "path") {
        if (name === "split" && lit(n.arguments[0]) === "/" && rb.drop.length === 0) return { k: "segs", space: rb.space }
        if (name === "slice" || name === "substring") {
          const arg = ast.unwrap(n.arguments[0] as T.Node)
          if (ts.isNumericLiteral(arg) && arg.text === "1") return rb
          if (ts.isPropertyAccessExpression(arg) && arg.name.text === "length") {
            const l = lit(arg.expression)
            if (l !== null) return { ...rb, drop: [...rb.drop, ...segmentsOf(l)] }
          }
          return null
        }
        if (name === "replace" || name === "replaceAll") return rb
        return null
      }
      if (rb?.k === "segs") {
        if (name === "filter" || name === "map") return rb
        if (name === "join" && lit(n.arguments[0]) === "/") return { k: "path", space: rb.space, drop: [] }
      }
      return null
    }
    return null
  }
  /** `RE.exec(P)`, `P.match(RE)`: a regex matched against a path. */
  const matchOf = (node: T.Node, env: Map<string, Binding>): Binding | null => {
    const n = ast.unwrap(node)
    if (!ts.isCallExpression(n)) return null
    const callee = ast.unwrap(n.expression)
    if (!ts.isPropertyAccessExpression(callee)) return null
    const name = callee.name.text
    let re: T.Node | undefined
    let pathExpr: T.Node | undefined
    if (name === "exec" || name === "test") { re = callee.expression; pathExpr = n.arguments[0] }
    else if (name === "match") { re = n.arguments[0]; pathExpr = callee.expression }
    else return null
    const p = bind(pathExpr, env)
    const template = regexTemplate(re)
    return p?.k === "path" && template ? { k: "match", space: p.space, drop: p.drop, template } : null
  }

  // ---------------- appliers ----------------
  const claimSpace = (s: PState, space: Space): boolean => {
    if (s.space === null) { s.space = space; return true }
    return s.space === space
  }
  const setSeg = (s: PState, index: number, value: string) => {
    const prev = s.segs.get(index)
    if (prev !== undefined && prev !== value) { s.dead = true; return }
    s.segs.set(index, value)
    s.min = Math.max(s.min, index + 1)
  }
  const applyTemplate = (s: PState, space: Space, drop: string[], tpl: Template, closed: boolean) => {
    if (!claimSpace(s, space)) return
    const all: Template = [...drop.map((d) => ({ lit: d })), ...tpl]
    all.forEach((part, i) => {
      if (part.lit !== undefined) setSeg(s, i, part.lit)
      else if (part.name && !s.names.has(i)) s.names.set(i, part.name)
    })
    s.min = Math.max(s.min, all.length)
    if (closed) {
      if (s.len !== null && s.len !== all.length) s.dead = true
      else s.len = all.length
    }
    s.count++
  }
  const narrowMethods = (s: PState, methods: string[]) => {
    const next = s.methods ? s.methods.filter((m) => methods.includes(m)) : [...methods]
    if (next.length === 0) s.dead = true
    s.methods = next
  }
  const methodAtom = (methods: string[]): Atom => ({
    t: "atom",
    apply: (s) => {
      narrowMethods(s, methods)
      s.methodCode = true
      s.count++
    },
  })
  const atomOf = (a: Binding, other: T.Node, env: Map<string, Binding>): Cond | null => {
    if (a.k === "method") {
      const v = lit(other)
      return v !== null && HTTP.has(v.toUpperCase()) ? methodAtom([v.toUpperCase()]) : null
    }
    if (a.k === "seg") {
      const v = lit(other)
      if (v === null) return null
      return { t: "atom", apply: (s) => { if (!claimSpace(s, a.space)) return; setSeg(s, a.index, v); s.count++ } }
    }
    if (a.k === "path") {
      const v = lit(other)
      if (v === null) return null
      const parts = segmentsOf(v)
      return { t: "atom", apply: (s) => applyTemplate(s, a.space, a.drop, parts.map((x) => ({ lit: x })), true), negate: excluder(a.space, [...a.drop, ...parts], false) }
    }
    if (a.k === "len") {
      const o = ast.unwrap(other)
      if (!ts.isNumericLiteral(o)) return null
      const num = Number(o.text)
      return { t: "atom", apply: (s) => { if (!claimSpace(s, a.space)) return; if (s.len !== null && s.len !== num) s.dead = true; else s.len = num; s.min = Math.max(s.min, num); s.count++ } }
    }
    void env
    return null
  }
  const excluder = (space: Space, parts: (string | null)[], open: boolean, more = false): Applier => (s) => { if (parts.length > 0 && claimSpace(s, space)) s.excl.push({ space, parts, open, ...(more ? { more } : {}) }) }
  /** The state provably stands for a path that was already answered above. */
  const isExcluded = (s: PState): boolean =>
    (s.len !== null && s.len < s.min) || s.excl.some((e) => e.space === s.space && (e.open ? s.min >= e.parts.length + (e.more ? 1 : 0) : s.len === e.parts.length) && e.parts.every((p, i) => p === null || s.segs.get(i) === p))
  const matchAtom = (m: Extract<Binding, { k: "match" }>): Cond => {
    const atoms = expandTemplate(m.template).map((tpl): Cond => ({ t: "atom", apply: (s) => applyTemplate(s, m.space, m.drop, tpl, true), negate: excluder(m.space, [...m.drop, ...tpl.map((x) => x.lit ?? null)], false) }))
    return atoms.length === 1 ? atoms[0]! : { t: "or", items: atoms }
  }

  // ---------------- conditions ----------------
  const parseCond = (node: T.Node, env: Map<string, Binding>): Cond => {
    const n = ast.unwrap(node)
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) return { t: "not", x: parseCond(n.operand, env) }
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind
      if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
        const t = op === ts.SyntaxKind.AmpersandAmpersandToken ? "and" : "or"
        const items: Cond[] = []
        for (const side of [n.left, n.right]) {
          const c = parseCond(side, env)
          if (c.t === t) items.push(...c.items)
          else items.push(c)
        }
        return { t, items }
      }
      const eq = op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken
      const ne = op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken
      if (eq || ne) {
        const c = eqCond(n.left, n.right, env)
        return c ? (ne ? { t: "not", x: c } : c) : { t: "unk" }
      }
      const rel = op === ts.SyntaxKind.GreaterThanEqualsToken ? ">=" : op === ts.SyntaxKind.GreaterThanToken ? ">" : op === ts.SyntaxKind.LessThanToken ? "<" : op === ts.SyntaxKind.LessThanEqualsToken ? "<=" : null
      if (rel) {
        const l = bind(n.left, env)
        const r = ast.unwrap(n.right)
        if (l?.k === "len" && ts.isNumericLiteral(r)) {
          const num = Number(r.text)
          const min = rel === ">=" || rel === "<" ? num : num + 1
          const atom: Cond = { t: "atom", apply: (s) => { if (claimSpace(s, l.space)) { s.min = Math.max(s.min, min); s.count++ } } }
          return rel === ">=" || rel === ">" ? atom : { t: "not", x: atom }
        }
      }
      return { t: "unk" }
    }
    if (ts.isIdentifier(n)) {
      const b = env.get(n.text)
      if (b?.k === "match") return matchAtom(b)
      return { t: "unk" }
    }
    if (ts.isCallExpression(n)) {
      const callee = ast.unwrap(n.expression)
      if (ts.isPropertyAccessExpression(callee)) {
        const name = callee.name.text
        if (name === "startsWith") {
          const p = bind(callee.expression, env)
          const v = lit(n.arguments[0])
          if (p?.k === "path" && v !== null) {
            const parts = segmentsOf(v)
            const more = v.endsWith("/")
            return { t: "atom", apply: (s) => applyTemplate(s, p.space, p.drop, parts.map((x) => ({ lit: x })), false), negate: excluder(p.space, [...p.drop, ...parts], true, more) }
          }
        }
        if (name === "includes" || name === "has") {
          const arr = ast.unwrap(callee.expression)
          const m = bind(n.arguments[0], env)
          if (m?.k === "method" && ts.isArrayLiteralExpression(arr)) {
            const list = arr.elements.map((e) => lit(e)).filter((x): x is string => x !== null).map((x) => x.toUpperCase())
            if (list.length > 0 && list.every((x) => HTTP.has(x))) return methodAtom(list)
          }
          // `["a/b", "a/b/c"].includes(path)`: the path is one of these
          if (m?.k === "path" && ts.isArrayLiteralExpression(arr)) {
            const list = arr.elements.map((e) => lit(e)).filter((x): x is string => x !== null)
            if (list.length > 0 && list.length === arr.elements.length && list.length <= MAX_VARIANTS) {
              const atoms = list.map((v): Cond => ({ t: "atom", apply: (s) => applyTemplate(s, m.space, m.drop, segmentsOf(v).map((x) => ({ lit: x })), true), negate: excluder(m.space, [...m.drop, ...segmentsOf(v)], false) }))
              return atoms.length === 1 ? atoms[0]! : { t: "or", items: atoms }
            }
          }
        }
      }
      const m = matchOf(n, env)
      if (m?.k === "match") return matchAtom(m)
    }
    return { t: "unk" }
  }
  const eqCond = (left: T.Node, right: T.Node, env: Map<string, Binding>): Cond | null => {
    const l = ast.unwrap(left), r = ast.unwrap(right)
    const isNil = (x: T.Node) => x.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(x) && x.text === "undefined")
    for (const [a, b] of [[l, r], [r, l]] as const) {
      const ba = bind(a, env)
      if (ba?.k === "match" && isNil(b)) return { t: "not", x: matchAtom(ba) }
    }
    // `x === "lit"` in either order
    for (const [a, b] of [[l, r], [r, l]] as const) {
      const ba = ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a) ? null : bind(a, env)
      if (!ba) continue
      const c = atomOf(ba, b, env)
      if (c) return c
    }
    return null
  }
  /** What holds when the condition is true: alternatives (OR) of constraint lists (AND). */
  const pos = (c: Cond): Alt[] => {
    switch (c.t) {
      case "atom": return [[c.apply]]
      case "unk": return [[]]
      case "not": return neg(c.x)
      case "and": {
        let acc: Alt[] = [[]]
        for (const item of c.items) {
          const alts = pos(item)
          acc = acc.flatMap((a) => alts.map((b) => [...a, ...b])).slice(0, 8)
        }
        return acc
      }
      case "or": return c.items.flatMap(pos).slice(0, 8)
    }
  }
  /** What holds when the condition is false. */
  let negOn = false
  const negated = (c: Cond): Alt[] => { negOn = true; try { return neg(c) } finally { negOn = false } }
  const neg = (c: Cond): Alt[] => {
    switch (c.t) {
      case "atom": return [negOn && c.negate ? [c.negate] : []]
      case "unk": return [[]]
      case "not": return pos(c.x)
      case "and": return c.items.flatMap(neg).slice(0, 8)
      case "or": {
        let acc: Alt[] = [[]]
        for (const item of c.items) {
          const alts = neg(item)
          acc = acc.flatMap((a) => alts.map((b) => [...a, ...b])).slice(0, 8)
        }
        return acc
      }
    }
  }
  const recognised = (alts: Alt[]) => alts.some((a) => a.length > 0)
  /** Every alternative says something: only then a guard narrows what follows. */
  const constrains = (alts: Alt[]) => alts.length > 0 && alts.every((a) => a.length > 0)
  const apply = (s: PState, alt: Alt) => { for (const f of alt) f(s) }

  // ---------------- leaves ----------------
  const NIL_RETURN = (e: T.Expression | undefined) => {
    if (!e) return true
    const u = ast.unwrap(e)
    return u.kind === ts.SyntaxKind.NullKeyword || u.kind === ts.SyntaxKind.TrueKeyword || u.kind === ts.SyntaxKind.FalseKeyword || (ts.isIdentifier(u) && u.text === "undefined") || ts.isVoidExpression(u)
  }
  const RESPONDS = /^(?:res|reply|response|ctx|c)\.(?:json|send|end|write|writeHead|status|type|redirect)\b|^(?:Response|NextResponse)\b|^new\s+(?:Next)?Response\b/
  /** A branch that answers with something (returns a value, writes a response) on its own top level; a guard that only returns null or throws is no route. */
  const answers = (nodes: readonly T.Node[]): boolean => {
    const top = (n: T.Node): boolean => {
      if (ts.isReturnStatement(n)) return !NIL_RETURN(n.expression)
      if (ts.isExpressionStatement(n)) return ts.isCallExpression(ast.unwrap(n.expression)) && RESPONDS.test(ast.unwrap(n.expression).getText().slice(0, 60))
      if (ts.isBlock(n)) return n.statements.some(top)
      if (ts.isTryStatement(n)) return n.tryBlock.statements.some(top)
      return false
    }
    return nodes.some(top)
  }
  const answerText = (nodes: readonly T.Node[]): string => {
    const out: string[] = []
    const top = (n: T.Node): void => {
      if (ts.isReturnStatement(n)) { if (n.expression) out.push(n.expression.getText()); return }
      if (ts.isExpressionStatement(n)) { const t = ast.unwrap(n.expression).getText().slice(0, 300); if (RESPONDS.test(t)) out.push(t); return }
      if (ts.isBlock(n)) n.statements.forEach(top)
      else if (ts.isTryStatement(n)) n.tryBlock.statements.forEach(top)
    }
    nodes.forEach(top)
    return out.join("\n")
  }
  const STUB = /\b(404|405|410|501)\b|not\s*found|не найден|отключен/i // i18n-ignore: matches the text of error answers in the scanned code, never shown
  const calls = (nodes: readonly T.Node[]): T.CallExpression[] => {
    const out: T.CallExpression[] = []
    for (const node of nodes) {
      const visit = (n: T.Node): void => {
        if (isFnLike(n)) return
        if (ts.isCallExpression(n)) out.push(n)
        ts.forEachChild(n, visit)
      }
      visit(node)
    }
    return out
  }
  const targetFn = (call: T.CallExpression): { fn: FnLike; file: string } | null => {
    const callee = ast.unwrap(call.expression)
    if (ts.isIdentifier(callee)) {
      const d = project.resolveIdent(callee, callee.text)
      return d?.fn ? { fn: d.fn, file: d.file } : null
    }
    if (ts.isPropertyAccessExpression(callee)) {
      const m = project.memberDecl(callee)
      return m?.fn ? { fn: m.fn, file: m.file } : null
    }
    return null
  }
  const nameOfCallee = (call: T.CallExpression): string => {
    const callee = ast.unwrap(call.expression)
    return ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ""
  }
  /** The function a branch hands over to: the first project function it calls (those returned or awaited first), else the branch itself. */
  const handlerOf = (nodes: readonly T.Node[], file: string, stack: FnLike[]): HandlerRef | null => {
    const list = calls(nodes)
    const inReturn = (c: T.CallExpression) => { for (let p: T.Node | undefined = c.parent; p; p = p.parent) { if (ts.isReturnStatement(p)) return true; if (ts.isBlock(p) || ts.isSourceFile(p)) return false } return false }
    for (const pass of [0, 1]) {
      for (const c of list) {
        if (pass === 0 && !inReturn(c)) continue
        if (NOT_A_HANDLER.test(nameOfCallee(c))) continue
        const t = targetFn(c)
        if (t && !stack.includes(t.fn)) return { fn: t.fn, file: t.file }
      }
    }
    const holder = stack[stack.length - 1]
    return holder ? { fn: holder, file, body: nodes.length === 1 ? nodes[0] : (nodes[0]?.parent ?? nodes[0]) } : null
  }

  /** The full path a state stands for (parameters as {name}), or null when it is not a path of its own. */
  const pathOf = (s: PState): string | null => {
    if (!s.space) return null
    // no length check in the code: the segments it names are the path (needs a method the code checks, or two fixed segments)
    const len = s.len ?? (s.min >= 2 ? s.min : 0)
    if (len === 0) return null
    const parts: string[] = []
    const used = new Set<string>()
    let literals = 0
    for (let i = 0; i < len; i++) {
      const l = s.segs.get(i)
      if (l !== undefined) { parts.push(l); literals++; continue }
      // a one- or two-letter name (`const [a, b] = segments`) says nothing: the parameter is an id
      let name = s.names.get(i)
      if (!name || name.length <= 2) name = "id"
      let unique = name
      for (let k = 2; used.has(unique); k++) unique = `${name}${k}`
      used.add(unique)
      parts.push(`{${unique}}`)
    }
    if (literals === 0) return null
    const path = `/${parts.join("/")}`
    return s.space === "rel" ? `${input.base.replace(/\/+$/, "")}${path}` : path
  }

  /** A branch that keeps reading the path (compares it, slices it, matches it) after the part the state knows: it is a router of its own, not a leaf. */
  const readsPathFurther = (nodes: readonly T.Node[], env: Map<string, Binding>): boolean => {
    const isPathy = (b: Binding | undefined) => !!b && (b.k === "path" || b.k === "segs" || b.k === "seg" || b.k === "len" || b.k === "match")
    let found = false
    const visit = (n: T.Node): void => {
      if (found) return
      if (ts.isIdentifier(n) && (isPathy(env.get(n.text)) || guessIdent(n.text)?.k === "path" || guessIdent(n.text)?.k === "segs")) {
        const p = n.parent
        const asArgument = p && ts.isCallExpression(p) && p.arguments.includes(n as T.Expression)
        const isDecl = p && ts.isVariableDeclaration(p) && p.name === n
        if (!asArgument && !isDecl && !(ts.isPropertyAccessExpression(p) && p.name === n)) { found = true; return }
      }
      ts.forEachChild(n, visit)
    }
    for (const n of nodes) visit(n)
    return found
  }

  const emit = (s: PState, nodes: readonly T.Node[], at: T.Node, file: string, stack: FnLike[], entryMethods: string[] | null, env: Map<string, Binding>): number => {
    if (s.dead || !s.space || isExcluded(s)) return 0
    if (s.fuzzy && s.len === null) return 0
    const path = pathOf(s)
    if (path === null) return 0
    if (!answers(nodes)) return 0
    // a prefix with no length check whose branch goes on reading the path: its real routes are below, and the ones that were not read are not guessed
    if (s.len === null && readsPathFurther(nodes, env)) return 0
    // a stub answers 404/405/not implemented and nothing else: look at what is answered, not at a `throw 405` guard before it
    const text = answerText(nodes)
    if (text.length < 400 && STUB.test(text) && !calls(nodes).some((c) => targetFn(c))) return 0
    const methods = (s.methods ?? ["GET"]).filter((m) => !entryMethods || entryMethods.includes(m))
    if (!s.methods) anyMethod++
    let count = 0
    const handler = handlerOf(nodes, file, stack)
    for (const method of methods) {
      const key = `${method} ${path}`
      if (seen.has(key) || routes.length >= MAX_ROUTES) continue
      seen.add(key)
      routes.push({ method, path, file, node: at, ...(s.len === null ? { inexact: true } : {}), symbol: fnSymbol(stack[stack.length - 1] ?? at), handler })
      count++
    }
    return count
  }


  // ---------------- route tables ----------------
  interface TableRow { method: string; tpl: Template; handler?: T.Node; node: T.Node }
  /** A path written as text: `/x/:id`, `/x/{id}`, or (with groups or classes) a regex source. */
  const tplOfPathText = (text: string): Template | null => {
    if (/[()\\[]/.test(text)) return templateOfRegex(`/${text}/`)
    const tpl: Template = []
    for (const seg of text.split("/").filter(Boolean)) {
      const m = /^:([A-Za-z_]\w*)\??$/.exec(seg) ?? /^\{([^}]+)\}$/.exec(seg) ?? /^\[([^\]]+)\]$/.exec(seg)
      tpl.push(m ? { name: m[1]!.replace(/^\.\.\./, "") } : { lit: seg })
    }
    return tpl.length > 0 ? tpl : null
  }
  const tplOfPathNode = (node: T.Node | undefined, depth = 0): Template | null => {
    if (!node || depth > 3) return null
    const n = ast.unwrap(node)
    if (ts.isRegularExpressionLiteral(n)) return templateOfRegex(n.text)
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const callee = ast.unwrap(n.expression)
      // `exact("/runs")`, `new RegExp("^/x$")`, `pathToRegexp("/x/:id")`: the first argument is the path
      if (ts.isNewExpression(n) && ts.isIdentifier(callee) && callee.text === "RegExp") { const src = lit(n.arguments?.[0]); return src === null ? null : templateOfRegex(`/${src}/`) }
      return tplOfPathNode(n.arguments?.[0], depth + 1)
    }
    const text = loose(n)
    return text !== null && text.startsWith("/") ? tplOfPathText(text) : null
  }
  /** A string with the parts that are not constant (`${ID}` computed at run time) replaced by "any segment". */
  const loose = (node: T.Node): string | null => {
    const n = ast.unwrap(node)
    if (ts.isTemplateExpression(n)) return n.head.text + n.templateSpans.map((sp) => (lit(sp.expression) ?? "[^/]+") + sp.literal.text).join("")
    return lit(n)
  }
  /** An array of `{ method, path | pattern | url }` objects, or an object keyed by `"GET /x"`: the routes it lists. */
  const tableRows = (init: T.Node | undefined): TableRow[] => {
    if (!init) return []
    let n = ast.unwrap(init)
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "freeze" && n.arguments[0]) n = ast.unwrap(n.arguments[0])
    const rows: TableRow[] = []
    if (ts.isArrayLiteralExpression(n)) {
      for (const el of n.elements) {
        const o = ast.unwrap(el)
        if (!ts.isObjectLiteralExpression(o)) continue
        const method = lit(ast.objectProp(o, "method"))?.toUpperCase()
        const tpl = tplOfPathNode(ast.objectProp(o, "path") ?? ast.objectProp(o, "pattern") ?? ast.objectProp(o, "url") ?? ast.objectProp(o, "route") ?? ast.objectProp(o, "regex"))
        if (method && HTTP.has(method) && tpl) for (const t of expandTemplate(tpl)) rows.push({ method, tpl: t, handler: ast.objectProp(o, "handler") ?? ast.objectProp(o, "fn") ?? ast.objectProp(o, "controller"), node: o })
      }
    } else if (ts.isObjectLiteralExpression(n)) {
      for (const p of n.properties) {
        if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p) && !ts.isMethodDeclaration(p)) continue
        const key = ts.isShorthandPropertyAssignment(p) ? p.name.text : ast.propKey(p.name)
        const m = key ? /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S*)$/i.exec(key) : null
        const tpl = m ? tplOfPathText(m[2]!) : null
        if (m && tpl) for (const t of expandTemplate(tpl)) rows.push({ method: m[1]!.toUpperCase(), tpl: t, handler: ts.isPropertyAssignment(p) ? p.initializer : undefined, node: p })
      }
    }
    return rows.length >= 2 ? rows : []
  }
  /** The route tables a function reads while it holds the path: every row is a route under the path it was given. */
  const walkTables = (fn: FnLike, file: string, s: PState, path: Extract<Binding, { k: "path" }>, frame: Frame): number => {
    const body = (fn as T.FunctionLikeDeclaration).body
    if (!body) return 0
    const done = new Set<T.Node>()
    let n = 0
    const visit = (node: T.Node): void => {
      if (outOfBudget()) return
      if (ts.isIdentifier(node) && !ts.isVariableDeclaration(node.parent) && !ts.isPropertyAccessExpression(node.parent)) {
        const d = project.resolveIdent(node, node.text)
        if (d?.init && !done.has(d.node)) {
          done.add(d.node)
          for (const row of tableRows(d.init)) {
            const s2 = clone(s)
            applyTemplate(s2, path.space, path.drop, row.tpl, true)
            narrowMethods(s2, [row.method])
            s2.methodCode = true
            if (s2.dead) continue
            const full = pathOf(s2)
            if (full === null) continue
            const key = `${row.method} ${full}`
            if (seen.has(key) || routes.length >= MAX_ROUTES) continue
            seen.add(key)
            let handler: HandlerRef | null = null
            if (row.handler) {
              const h = ast.unwrap(row.handler)
              const f = ts.isArrowFunction(h) || ts.isFunctionExpression(h) ? h : ts.isIdentifier(h) ? project.resolveIdent(h, h.text)?.fn : undefined
              if (f) handler = { fn: f, file: toPosix(row.node.getSourceFile().fileName) }
            }
            routes.push({ method: row.method, path: full, file: toPosix(row.node.getSourceFile().fileName), node: row.node, symbol: fnSymbol(fn), handler })
            n++
          }
        }
      }
      if (isFnLike(node) && node !== fn) return
      ts.forEachChild(node, visit)
    }
    visit(body)
    void file; void frame
    return n
  }

  // ---------------- the walk ----------------
  interface Frame { file: string; stack: FnLike[]; entryMethods: string[] | null; depth: number }

  const stmtsOf = (st: T.Statement): readonly T.Statement[] => (ts.isBlock(st) ? st.statements : [st])

  /** The expression uses a value that stands for the path (or a part of it). */
  const mentionsPath = (node: T.Node, env: Map<string, Binding>): boolean => {
    let found = false
    const visit = (n: T.Node): void => {
      if (found) return
      if (ts.isIdentifier(n)) { const b = env.get(n.text) ?? guessIdent(n.text); if (b && b.k !== "method" && b.k !== "len" && b.k !== "other" && b.k !== "params") { found = true; return } }
      ts.forEachChild(n, visit)
    }
    visit(node)
    return found
  }
  const bindDecl = (d: T.VariableDeclaration, env: Map<string, Binding>, s: PState): void => {
    const init = d.initializer
    if (!init) return
    if (ts.isIdentifier(d.name)) {
      const b = matchOf(init, env) ?? bind(init, env) ?? (mentionsPath(init, env) ? ({ k: "alias" } as Binding) : null)
      if (b && b.k !== "method") {
        env.set(d.name.text, b)
        if (b.k === "seg" && !s.names.has(b.index)) s.names.set(b.index, d.name.text)
      } else if (b) env.set(d.name.text, b)
      else env.set(d.name.text, { k: "other" })
      return
    }
    if (ts.isObjectBindingPattern(d.name)) {
      const initText = ast.unwrap(init).getText()
      for (const el of d.name.elements) {
        if (!ts.isIdentifier(el.name)) continue
        const key = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text
        if (key === "pathname") env.set(el.name.text, { k: "path", space: "abs", drop: [] })
        else if (key === "method") env.set(el.name.text, { k: "method" })
        else if (/^(slug|slugs|path|segments)$/.test(key) && /params/i.test(initText)) env.set(el.name.text, { k: "segs", space: "rel" })
      }
      return
    }
    if (ts.isArrayBindingPattern(d.name)) {
      const b = bind(init, env)
      if (b?.k !== "segs") return
      d.name.elements.forEach((el, i) => {
        if (ts.isOmittedExpression(el) || !ts.isIdentifier(el.name)) return
        env.set(el.name.text, { k: "seg", space: b.space, index: i })
        if (!s.names.has(i)) s.names.set(i, el.name.text)
      })
    }
  }

  /** A call that hands the path, the method or the request over to a project function: that function is walked with the same state. */
  const delegations = (node: T.Node, s: PState, env: Map<string, Binding>, frame: Frame): number => {
    let n = 0
    for (const call of calls([node])) {
      if (outOfBudget() || s.dead) break
      const t = targetFn(call)
      if (!t || frame.stack.includes(t.fn) || frame.depth >= MAX_DEPTH) continue
      const args = call.arguments.map((a) => bind(a, env))
      const requestArg = call.arguments.some((a) => { const u = ast.unwrap(a); return ts.isIdentifier(u) && REQUEST_NAME.test(u.text) })
      if (!requestArg && !args.some((a) => a && (a.k === "path" || a.k === "segs" || a.k === "method" || a.k === "params"))) continue
      // a path that is already narrowed is only followed into a callee that is handed the path (else it reads another one)
      if (s.space !== null && !args.some((a) => a && (a.k === "path" || a.k === "segs"))) continue
      const s2 = clone(s)
      for (const a of args) if (a?.k === "method" && a.value) narrowMethods(s2, [a.value])
      if (s2.dead) continue
      n += walkFn(t.fn, t.file, s2, args, { ...frame, file: t.file, stack: [...frame.stack, t.fn], depth: frame.depth + 1 })
    }
    return n
  }

  const walkFn = (fn: FnLike, file: string, s: PState, args: (Binding | null)[], frame: Frame): number => {
    const env = new Map<string, Binding>()
    fn.parameters.forEach((p, i) => {
      if (ts.isIdentifier(p.name) && args[i]) env.set(p.name.text, args[i]!)
      else if (ts.isObjectBindingPattern(p.name)) {
        // `{ slug }` taken from the `params` a Next route hands over
        if (args[i]?.k === "params") for (const el of p.name.elements) {
          const key = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : ts.isIdentifier(el.name) ? el.name.text : ""
          if (ts.isIdentifier(el.name) && /^(slug|slugs|path|segments)$/.test(key)) env.set(el.name.text, { k: "segs", space: "rel" })
        }
      }
    })
    const body = (fn as T.FunctionLikeDeclaration).body
    if (!body) return 0
    const pathArg = args.find((a): a is Extract<Binding, { k: "path" }> => a?.k === "path")
    const fromTables = pathArg ? walkTables(fn, file, clone(s), pathArg, frame) : 0
    if (!ts.isBlock(body)) return fromTables + delegations(body, s, env, frame)
    return fromTables + block(body.statements, s, env, frame, s.count)
  }

  const block = (stmts: readonly T.Statement[], s: PState, env: Map<string, Binding>, frame: Frame, base: number, from = 0, at?: T.Node): number => {
    let n = 0
    for (let i = from; i < stmts.length; i++) {
      const st = stmts[i]!
      if (s.dead || outOfBudget()) break
      steps++
      const r = statement(st, s, env, frame)
      n += r.n
      if (r.fork && r.fork.length > 1) {
        // a guard that holds in more than one way: what follows is walked once per way
        for (const alt of r.fork) {
          const s2 = clone(s)
          apply(s2, alt)
          if (!s2.dead) n += block(stmts, s2, cloneEnv(env), frame, base, i + 1, at)
        }
        return n
      }
      if (r.fork && r.fork.length === 1) apply(s, r.fork[0]!)
    }
    if (n === 0 && s.count > base && !s.dead && stmts.length > 0) n += emit(s, stmts, at ?? stmts[0]!, frame.file, frame.stack, frame.entryMethods, env)
    return n
  }

  const branch = (st: T.Statement, s: PState, env: Map<string, Binding>, frame: Frame, base: number, at?: T.Node): number => block(stmtsOf(st), s, cloneEnv(env), frame, base, 0, at)

  interface Step { n: number; fork?: Alt[] }
  const statement = (st: T.Statement, s: PState, env: Map<string, Binding>, frame: Frame): Step => {
    if (ts.isVariableStatement(st)) {
      let n = 0
      for (const d of st.declarationList.declarations) {
        bindDecl(d, env, s)
        if (d.initializer) n += delegations(d.initializer, s, env, frame)
      }
      return { n }
    }
    if (ts.isIfStatement(st)) return ifStatement(st, s, env, frame)
    if (ts.isSwitchStatement(st)) return { n: switchStatement(st, s, env, frame) }
    if (ts.isBlock(st)) return { n: block(st.statements, clone(s), cloneEnv(env), frame, s.count) }
    if (ts.isTryStatement(st)) return { n: block(st.tryBlock.statements, s, env, frame, s.count) }
    if (ts.isReturnStatement(st) || ts.isExpressionStatement(st)) return { n: delegations(st, s, env, frame) }
    return { n: 0 }
  }

  const terminates = (st: T.Statement): boolean => {
    const last = ts.isBlock(st) ? st.statements[st.statements.length - 1] : st
    return !!last && (ts.isReturnStatement(last) || ts.isThrowStatement(last))
  }

  const mentionsAlias = (node: T.Node, env: Map<string, Binding>): boolean => {
    let found = false
    const visit = (n: T.Node): void => {
      if (found) return
      if (ts.isIdentifier(n) && env.get(n.text)?.k === "alias") { found = true; return }
      ts.forEachChild(n, visit)
    }
    visit(node)
    return found
  }
  const ifStatement = (st: T.IfStatement, s: PState, env: Map<string, Binding>, frame: Frame): Step => {
    const cond = parseCond(st.expression, env)
    const yes = pos(cond), no = neg(cond)
    let n = 0
    let fork: Alt[] | undefined
    if (cond.t === "unk") n += delegations(st.expression, s, env, frame)
    const base = s.count
    const aliasInCond = [...env.values()].some((b) => b.k === "alias") && mentionsAlias(st.expression, env)
    if (recognised(yes)) {
      for (const alt of yes) {
        const s2 = clone(s)
        apply(s2, alt)
        if (aliasInCond) s2.fuzzy = true
        if (!s2.dead) n += branch(st.thenStatement, s2, env, frame, base, st)
      }
      // the branch answers and leaves: what follows is for the paths it did not take
      if (!st.elseStatement && terminates(st.thenStatement)) { const after = negated(cond); if (constrains(after)) fork = after }
    } else if (constrains(no) && terminates(st.thenStatement)) {
      // an early-return guard: what is left runs under its negation. `path === "x" || path.startsWith("x/")` is a section guard:
      // the exact path of the section is not a route of its own, only what is under it
      const probes = no.map((alt) => { const p = clone(s); apply(p, alt); return p })
      const open = no.filter((_, i) => probes[i]!.len === null)
      fork = open.length > 0 && open.length < no.length ? open : no
    } else {
      n += branch(st.thenStatement, clone(s), env, frame, s.count)
    }
    if (st.elseStatement) {
      const s2 = clone(s)
      if (constrains(no) && no.length === 1) apply(s2, no[0]!)
      if (!s2.dead) n += branch(st.elseStatement, s2, env, frame, s2.count, st.elseStatement)
    }
    return { n, ...(fork ? { fork } : {}) }
  }

  const switchStatement = (st: T.SwitchStatement, s: PState, env: Map<string, Binding>, frame: Frame): number => {
    const d = bind(st.expression, env)
    let n = 0
    let pending: Cond[] = []
    for (const clause of st.caseBlock.clauses) {
      if (ts.isCaseClause(clause)) {
        const c = d ? atomOf(d, clause.expression, env) : null
        if (c) pending.push(c)
      }
      if (clause.statements.length === 0) continue
      const stmts = clause.statements.filter((x) => !ts.isBreakStatement(x))
      const base = s.count
      if (ts.isDefaultClause(clause) || pending.length === 0) {
        n += block(stmts, clone(s), cloneEnv(env), frame, s.count)
      } else {
        for (const c of pending) {
          const s2 = clone(s)
          for (const alt of pos(c)) apply(s2, alt)
          if (!s2.dead) n += block(stmts, s2, cloneEnv(env), frame, base, 0, clause)
        }
      }
      pending = []
    }
    return n
  }

  // ---------------- run ----------------
  for (const entry of input.entries) {
    if (outOfBudget()) break
    const s = newState()
    if (entry.methods) s.methods = [...entry.methods]
    walkFn(entry.fn, entry.file, s, [], { file: entry.file, stack: [entry.fn], entryMethods: entry.allowed ?? entry.methods, depth: 0 })
  }
  return { routes, steps, anyMethod }
}

// ---------------- regex -> path template ----------------
/** A regular expression written for a whole path (`/^\/requests\/([\w-]+)$/`) as literal segments and parameters; null when it is anything more. */
export function templateOfRegex(literal: string): Template | null {
  const end = literal.lastIndexOf("/")
  let src = literal.slice(1, end)
  if (src.startsWith("^")) src = src.slice(1)
  if (src.endsWith("\\/?$")) src = `${src.slice(0, -4)}$`
  if (src.endsWith("$")) src = src.slice(0, -1)
  let out = ""
  const groups: string[] = []
  const altsOf = new Map<number, string[]>()
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!
    if (ch === "\\") {
      const nx = src[i + 1]
      if (nx === undefined) return null
      if (/[dwsDWSbB]/.test(nx)) return null
      out += nx
      i++
    } else if (ch === "(") {
      let depth = 1
      let j = i + 1
      let named = ""
      if (src.startsWith("?:", j)) j += 2
      else if (src.startsWith("?<", j) && src[j + 2] !== "=" && src[j + 2] !== "!") {
        const close = src.indexOf(">", j)
        if (close < 0) return null
        named = src.slice(j + 2, close)
        j = close + 1
      }
      for (; j < src.length && depth > 0; j++) {
        if (src[j] === "\\") j++
        else if (src[j] === "(") depth++
        else if (src[j] === ")") depth--
      }
      if (depth !== 0) return null
      const after = src[j]
      if (after === "?" || after === "*") return null
      // `(rename|move)`: a fixed set of words is a set of routes, not a parameter
      const innerStart = src.startsWith("?:", i + 1) ? i + 3 : named ? src.indexOf(">", i) + 1 : i + 1
      const inner = src.slice(innerStart, j - 1)
      if (after !== "+" && /^[A-Za-z0-9_.-]+(\|[A-Za-z0-9_.-]+)+$/.test(inner)) altsOf.set(groups.length, inner.split("|"))
      groups.push(named)
      out += `\u0001${groups.length - 1}\u0001`
      i = j - 1
      if (after === "+") i = j
    } else if (ch === "[") {
      const close = src.indexOf("]", i)
      if (close < 0) return null
      const q = src[close + 1]
      if (q !== "+" && q !== "*") return null
      groups.push("")
      out += `\u0001${groups.length - 1}\u0001`
      i = close + 1
    } else if (ch === "." && (src[i + 1] === "+" || src[i + 1] === "*")) {
      groups.push("")
      out += `\u0001${groups.length - 1}\u0001`
      i++
    } else if (/[?*+|{}^$]/.test(ch)) return null
    else out += ch
  }
  const tpl: Template = []
  let counter = 0
  for (const seg of out.split("/").filter(Boolean)) {
    const only = /^\u0001(\d+)\u0001$/.exec(seg)
    if (only) {
      const given = groups[Number(only[1])]
      const alts = altsOf.get(Number(only[1]))
      if (alts) { tpl.push({ alts }); continue }
      counter++
      tpl.push({ name: given || (counter === 1 ? "id" : `id${counter}`) })
    } else if (/\u0001/.test(seg)) {
      tpl.push({ lit: seg.replace(/\u0001\d+\u0001/g, "{param}") })
    } else tpl.push({ lit: seg })
  }
  return tpl.length > 0 ? tpl : null
}
