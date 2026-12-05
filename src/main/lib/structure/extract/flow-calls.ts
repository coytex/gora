/** Which project function a call expression runs: plain identifiers, `ns.fn` and `obj.method` of object literals. Class instances are not followed. */
import type * as T from "typescript"
import type { ExtractCtx, FnLike } from "./types"
import { toPosix } from "./walk"

export interface Callee {
  fn: FnLike
  /** Display name of the function (`submitOrder`, `orders.create`). */
  name: string
  /** Absolute path of the file that holds the function. */
  file: string
}

export function makeCalls(ctx: ExtractCtx) {
  const { ts, ast, project } = ctx

  function resolveCallee(call: T.CallExpression): Callee | null {
    const callee = ast.unwrap(call.expression)
    if (ts.isIdentifier(callee)) {
      const d = project.resolveIdent(callee, callee.text)
      return d?.fn ? { fn: d.fn, name: callee.text, file: toPosix(d.file) } : null
    }
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
      const m = project.memberDecl(callee)
      if (m?.fn) return { fn: m.fn, name: `${callee.expression.text}.${callee.name.text}`, file: toPosix(m.file) }
    }
    return null
  }

  return { resolveCallee }
}

export type Calls = ReturnType<typeof makeCalls>
