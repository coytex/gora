/** FastAPI routes: @app.get/post/... , @router.<method>, api_route, APIRouter(prefix) and include_router chains. */
import { funcOfDecorator, readStringList, resolveStr, siblingDecorators, splitArgs } from "./py-parse"
import { emitRoutes, type PyRegistry, type PyRoutes, type RouteHit } from "./py-registry"

const VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "options"])
const IS_FASTAPI = /(^|\n)\s*(?:from|import)\s+(?:fastapi|starlette)\b/

export function extractFastapi(reg: PyRegistry): PyRoutes {
  const hits: RouteHit[] = []
  for (const file of reg.files) {
    const fastFile = IS_FASTAPI.test(file.text)
    for (const d of file.decorators) {
      if (!VERBS.has(d.name) && d.name !== "api_route") continue
      if (!d.target) continue
      const v = reg.resolveVar(file, d.target)
      if (v ? v.ctor !== "FastAPI" && v.ctor !== "APIRouter" : !fastFile) continue
      const a = splitArgs(d.args)
      const path = resolveStr(a.pos[0] ?? a.kw.get("path"), file.consts)
      if (path === null) continue
      const methods = d.name === "api_route" ? readStringList(a.kw.get("methods"), file.consts) ?? ["GET"] : [d.name.toUpperCase()]
      const fn = funcOfDecorator(file, d)
      hits.push({
        file, line: d.line, fn, methods, path, prefixes: reg.prefixes(v),
        summary: resolveStr(a.kw.get("summary"), file.consts) ?? fn?.doc,
        middleware: fn ? siblingDecorators(file, fn, d) : undefined,
      })
    }
  }
  return emitRoutes(hits)
}
