import type * as T from "typescript"
import type { TS } from "./types"

export interface ChainCall {
  name: string
  args: T.NodeArray<T.Expression>
  node: T.CallExpression
  /** The identifier after the dot (absent for a plain `fn(...)` call). */
  nameNode: T.Node
  /** `fn(...)`: called by a bare identifier. */
  ident: boolean
}

export interface Chain {
  /** What the chain starts from: `z`, `app`, `new Hono()`, `z.coerce`...; null when it starts with a bare `fn(...)` call. */
  base: T.Expression | null
  calls: ChainCall[]
}

export function makeAst(ts: TS) {
  const unwrap = (node: T.Node): T.Node => {
    let n = node
    for (;;) {
      if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n) || ts.isTypeAssertionExpression(n)) n = n.expression
      else if (ts.isAwaitExpression(n)) n = n.expression
      else return n
    }
  }
  const ex = (node: T.Node): T.Expression => unwrap(node) as T.Expression

  /** `a.b(x).c(y)` -> base `a`, calls [b, c] (innermost first). */
  function chainOf(expr: T.Node): Chain {
    const calls: ChainCall[] = []
    let n: T.Node = unwrap(expr)
    for (;;) {
      if (!ts.isCallExpression(n)) break
      const callee = unwrap(n.expression)
      if (ts.isPropertyAccessExpression(callee)) {
        calls.unshift({ name: callee.name.text, args: n.arguments, node: n, nameNode: callee.name, ident: false })
        n = unwrap(callee.expression)
      } else if (ts.isIdentifier(callee)) {
        calls.unshift({ name: callee.text, args: n.arguments, node: n, nameNode: callee, ident: true })
        return { base: null, calls }
      } else {
        break
      }
    }
    return { base: n as T.Expression, calls }
  }

  const lineOf = (node: T.Node): number => {
    const sf = node.getSourceFile()
    return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
  }

  const stringOf = (node: T.Node | undefined): string | null => {
    if (!node) return null
    const n = unwrap(node)
    return ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text : null
  }

  const propKey = (name: T.PropertyName): string | null => {
    if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text
    return null
  }

  /** The initializer of `key` in an object literal (also unwraps `as const`). */
  function objectProp(obj: T.Node | undefined, key: string): T.Expression | undefined {
    if (!obj) return undefined
    const o = unwrap(obj)
    if (!ts.isObjectLiteralExpression(o)) return undefined
    for (const p of o.properties) {
      if (ts.isPropertyAssignment(p) && propKey(p.name) === key) return p.initializer
      if (ts.isShorthandPropertyAssignment(p) && p.name.text === key) return p.name
    }
    return undefined
  }

  /** The function literal behind an expression (arrow / function expression), if it is one. */
  const fnOfExpr = (node: T.Node | undefined) => {
    if (!node) return undefined
    const n = unwrap(node)
    return ts.isArrowFunction(n) || ts.isFunctionExpression(n) ? n : undefined
  }

  /** Source text collapsed to one line and cut to `max` characters. */
  const oneLine = (node: T.Node, max = 160): string => node.getText().replace(/\s+/g, " ").trim().slice(0, max)

  function walk(node: T.Node, visit: (n: T.Node) => void): void {
    visit(node)
    ts.forEachChild(node, (c) => walk(c, visit))
  }

  return { unwrap, ex, chainOf, lineOf, stringOf, propKey, objectProp, fnOfExpr, walk, oneLine }
}

export type Ast = ReturnType<typeof makeAst>
