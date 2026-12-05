/** Flask routes: @app.route / @bp.route / @bp.get..., add_url_rule, Blueprint url_prefix and register_blueprint chains. */
import { funcOfDecorator, readStringList, resolveStr, siblingDecorators, splitArgs, type PyFile } from "./py-parse"
import { emitRoutes, type PyRegistry, type PyRoutes, type RouteHit } from "./py-registry"

const VERBS = new Set(["get", "post", "put", "patch", "delete"])
const IS_FLASK = /(^|\n)\s*(?:from|import)\s+flask\b/
const IS_FASTAPI = /(^|\n)\s*(?:from|import)\s+(?:fastapi|starlette)\b/

export function extractFlask(reg: PyRegistry): PyRoutes {
  const hits: RouteHit[] = []
  for (const file of reg.files) {
    const flaskFile = IS_FLASK.test(file.text) && !IS_FASTAPI.test(file.text)
    for (const d of file.decorators) {
      if (d.name !== "route" && !VERBS.has(d.name)) continue
      if (!d.target) continue
      const v = reg.resolveVar(file, d.target)
      if (v ? v.ctor !== "Flask" && v.ctor !== "Blueprint" : !flaskFile) continue
      const a = splitArgs(d.args)
      const path = resolveStr(a.pos[0] ?? a.kw.get("rule"), file.consts)
      if (path === null) continue
      const methods = d.name === "route" ? readStringList(a.kw.get("methods"), file.consts) ?? ["GET"] : [d.name.toUpperCase()]
      const fn = funcOfDecorator(file, d)
      hits.push({
        file, line: d.line, fn, methods, path, summary: fn?.doc, prefixes: reg.prefixes(v),
        middleware: fn ? siblingDecorators(file, fn, d) : undefined,
      })
    }
    for (const call of file.rules) {
      const v = reg.resolveVar(file, call.target)
      if (v ? v.ctor !== "Flask" && v.ctor !== "Blueprint" : !flaskFile) continue
      const a = splitArgs(call.args)
      const path = resolveStr(a.pos[0] ?? a.kw.get("rule"), file.consts)
      if (path === null) continue
      const view = a.kw.get("view_func") ?? (a.pos[2] ?? (a.pos[1] && resolveStr(a.pos[1], file.consts) === null ? a.pos[1] : undefined))
      let methods = readStringList(a.kw.get("methods"), file.consts)
      let fn = null
      const plain = view && /^[A-Za-z_]\w*$/.test(view) ? view : null
      if (plain) fn = file.funcs().find((f) => f.name === plain && f.indent === 0) ?? null
      const cls = view ? /^([A-Za-z_]\w*)\.as_view\(/.exec(view)?.[1] : undefined
      if (cls && !methods) methods = classViewMethods(file, cls)
      hits.push({ file, line: call.line, fn, methods: methods && methods.length ? methods : ["GET"], path, summary: fn?.doc, prefixes: reg.prefixes(v) })
    }
  }
  return emitRoutes(hits)
}

/** HTTP methods a MethodView class defines (its get/post/... methods). */
function classViewMethods(file: PyFile, cls: string): string[] | null {
  const c = file.classes().find((x) => x.name === cls)
  if (!c) return null
  const own = file.funcs().filter((f) => f.line > c.line && f.line - 1 <= c.bodyTo)
  const indent = own[0]?.indent
  const out = own.filter((f) => f.indent === indent && VERBS.has(f.name)).map((f) => f.name.toUpperCase())
  return out.length ? out : null
}
