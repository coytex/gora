/**
 * Terminal outcomes of a handler path: `return c.json(x, N)` style responses and thrown errors, with the status of an
 * error class resolved statically (a `code -> status` registry, even one imported from a workspace package).
 */
import type * as T from "typescript"
import type { FlowExit } from "../../../../shared/structure"
import type { ExtractCtx } from "./types"

const RESPONDERS = new Set(["json", "text", "html", "body", "newResponse", "redirect", "notFound"])

export interface Responded {
  statuses: number[]
  /** A status argument was present but could not be evaluated. */
  unknown: boolean
}

export function makeExits(ctx: ExtractCtx) {
  const { ts, ast, project } = ctx

  /** Every number a status expression can take (a ternary has several). */
  const statusesOf = (node: T.Node | undefined, depth = 0): number[] => {
    if (!node || depth > 4) return []
    const n = ast.unwrap(node)
    if (ts.isConditionalExpression(n)) return [...statusesOf(n.whenTrue, depth + 1), ...statusesOf(n.whenFalse, depth + 1)]
    if (ts.isObjectLiteralExpression(n)) return statusesOf(ast.objectProp(n, "status"), depth + 1)
    const v = project.constNumber(n)
    return v === null ? [] : [v]
  }

  /** `X.json(...)` / `X.text(...)` / `X.notFound()` ... where X is one of the context names; null otherwise. */
  function respondOf(expr: T.Node | undefined, ctxNames: ReadonlySet<string>, pending: number | null): Responded | null {
    if (!expr) return null
    const e = ast.unwrap(expr)
    if (!ts.isCallExpression(e)) return null
    const callee = ast.unwrap(e.expression)
    if (!ts.isPropertyAccessExpression(callee) || !RESPONDERS.has(callee.name.text)) return null
    const recv = ast.unwrap(callee.expression)
    if (!ts.isIdentifier(recv) || !ctxNames.has(recv.text)) return null
    const name = callee.name.text
    if (name === "notFound") return { statuses: [404], unknown: false }
    const arg = e.arguments[1]
    if (name === "redirect") {
      if (!arg) return { statuses: [302], unknown: false }
      const s = statusesOf(arg)
      return { statuses: s, unknown: s.length === 0 }
    }
    if (!arg) return { statuses: [pending ?? 200], unknown: false }
    const s = statusesOf(arg)
    return { statuses: s, unknown: s.length === 0 }
  }

  const firstString = (args: readonly T.Expression[], index = 0): string | undefined => {
    const v = args[index] ? project.constString(args[index]) : null
    return v === null ? undefined : v
  }

  /** The status a class gives to a `new C(args)`: constructor parameters mapped to the arguments. */
  function classStatus(cls: T.ClassDeclaration, args: readonly T.Expression[]): number | null {
    const ctor = cls.members.find((m): m is T.ConstructorDeclaration => ts.isConstructorDeclaration(m))
    const params = ctor?.parameters.map((p) => (ts.isIdentifier(p.name) ? p.name.text : "")) ?? []
    const isStatusName = (n: string) => /^(status|statusCode|httpStatus|httpCode)$/.test(n)
    // evaluates to a number, null (unknown) or undefined (nullish: the next `??` operand applies)
    const evalExpr = (node: T.Node | undefined, depth: number): number | null | undefined => {
      if (!node || depth > 5) return null
      const n = ast.unwrap(node)
      if (ts.isNumericLiteral(n)) return Number(n.text)
      if (ts.isBinaryExpression(n) && (n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || n.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
        const left = evalExpr(n.left, depth + 1)
        return left === undefined ? evalExpr(n.right, depth + 1) : left
      }
      if (ts.isIdentifier(n)) {
        const i = params.indexOf(n.text)
        if (i >= 0) {
          const arg = args[i]
          if (!arg) return undefined
          const v = project.constNumber(arg)
          return v === null ? null : v
        }
        return project.constNumber(n)
      }
      if (ts.isElementAccessExpression(n)) {
        const key = ast.unwrap(n.argumentExpression)
        const reg = project.resolveExpr(n.expression)
        const obj = reg?.init ? ast.unwrap(reg.init) : null
        if (!obj || !ts.isObjectLiteralExpression(obj)) return null
        let code: string | null = null
        if (ts.isIdentifier(key)) {
          const i = params.indexOf(key.text)
          code = i >= 0 ? firstString(args, i) ?? null : project.constString(key)
        } else code = project.constString(key)
        if (code === null) return null
        const prop = ast.objectProp(obj, code)
        return prop ? project.constNumber(prop) : undefined
      }
      return project.constNumber(n)
    }
    const found: (number | null | undefined)[] = []
    if (ctor) {
      ast.walk(ctor, (n) => {
        if (!ts.isBinaryExpression(n) || n.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return
        const left = ast.unwrap(n.left)
        if (ts.isPropertyAccessExpression(left) && left.expression.kind === ts.SyntaxKind.ThisKeyword && isStatusName(left.name.text)) found.push(evalExpr(n.right, 0))
      })
      // `constructor(public status: number, ...)`
      ctor.parameters.forEach((p, i) => {
        if (ts.isIdentifier(p.name) && isStatusName(p.name.text) && p.modifiers?.length) found.push(args[i] ? project.constNumber(args[i]) : undefined)
      })
    }
    // `status = 404` field initializer
    for (const m of cls.members) {
      if (ts.isPropertyDeclaration(m) && ts.isIdentifier(m.name) && isStatusName(m.name.text) && m.initializer) found.push(evalExpr(m.initializer, 0))
    }
    const hit = found.find((v): v is number => typeof v === "number")
    return hit ?? null
  }

  /** The exit of `new C(args)`. */
  function exitOfNew(node: T.NewExpression, ctorArgs: readonly T.Expression[], depth: number): FlowExit {
    const callee = ast.unwrap(node.expression)
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ""
    if (name === "HTTPException") {
      const s = statusesOf(ctorArgs[0])
      const opts = ctorArgs[1]
      const message = opts ? project.constString(ast.objectProp(opts, "message")) : null
      return { status: s[0] ?? null, errorKind: "HTTPException", ...(message ? { message: message.slice(0, 160) } : {}) }
    }
    const decl = ts.isIdentifier(callee) ? project.resolveIdent(callee, callee.text) : project.resolveExpr(callee)
    const cls = decl && ts.isClassDeclaration(decl.node) ? decl.node : null
    if (!cls) {
      const msg = firstString(ctorArgs)
      return { status: null, errorKind: "unknown", ...(msg ? { message: msg.slice(0, 160) } : {}) }
    }
    const code = firstString(ctorArgs)
    const message = firstString(ctorArgs, 1)
    void depth
    return {
      status: classStatus(cls, ctorArgs), errorKind: "custom",
      ...(code ? { code: code.slice(0, 80) } : {}), ...(message ? { message: message.slice(0, 160) } : {}),
    }
  }

  /** The `new X(...)` a helper function returns (`conflict()`, `notFound()`), with the helper's own literal arguments. */
  function returnedNew(fn: T.FunctionLikeDeclaration): T.NewExpression | null {
    const body = fn.body
    if (!body) return null
    const candidates: T.Node[] = []
    if (!ts.isBlock(body)) candidates.push(body)
    else for (const st of body.statements) if (ts.isReturnStatement(st) && st.expression) candidates.push(st.expression)
    for (const c of candidates) {
      const e = ast.unwrap(c)
      if (ts.isNewExpression(e)) return e
    }
    return null
  }

  /** The exit of a thrown expression (the operand of `throw`, or of a `return` of an error in a callback). */
  function exitOfThrown(expr: T.Node, depth = 0): FlowExit {
    const e = ast.unwrap(expr)
    if (ts.isNewExpression(e)) return exitOfNew(e, e.arguments ? [...e.arguments] : [], depth)
    if (ts.isCallExpression(e) && depth < 2) {
      const callee = ast.unwrap(e.expression)
      let fn: T.FunctionLikeDeclaration | undefined
      if (ts.isIdentifier(callee)) fn = project.resolveIdent(callee, callee.text)?.fn
      else if (ts.isPropertyAccessExpression(callee)) fn = project.memberDecl(callee)?.fn
      const made = fn ? returnedNew(fn) : null
      if (made) return exitOfNew(made, made.arguments ? [...made.arguments] : [], depth + 1)
      const code = firstString(e.arguments)
      return { status: null, errorKind: "custom", ...(code ? { code: code.slice(0, 80) } : {}) }
    }
    return { status: null, errorKind: "unknown" }
  }

  /** True when the exit ends the request with an error (status 400+ or an unresolved thrown error). */
  const isErrorExit = (exit: FlowExit) => exit.status === null || exit.status >= 400

  return { statusesOf, respondOf, exitOfThrown, isErrorExit }
}

export type Exits = ReturnType<typeof makeExits>
