/** Next.js screens from file paths alone (app router and pages router): no AST, so it works even without TypeScript. */
import { DESIGN_SCAN_LIMITS, scanId, type ScanRoute } from "../../../../shared/design-scan"
import type { NextRoutesResult } from "./facts"
import type { AppRoot, ScanContext } from "./types"

const PAGE_FILE_RE = /^page\.(tsx|ts|jsx|js|mdx|md)$/
const LAYOUT_FILE_RE = /^layout\.(tsx|ts|jsx|js)$/
const HANDLER_FILE_RE = /^route\.(ts|js|tsx|jsx)$/
const PAGES_EXT_RE = /\.(tsx|ts|jsx|js|mdx|md)$/
const NON_ROUTE_RE = /\.(stories|story|test|spec)\.[a-z]+$/
// `(.)x`, `(..)x`, `(..)(..)x`, `(...)x`: a route that renders over another one, never a screen of its own
const INTERCEPT_RE = /^(?:\((?:\.|\.\.|\.\.\.)\))+./
const GROUP_RE = /^\([^.)][^)]*\)$/
const PAGES_SKIP = new Set(["_app", "_document", "_error", "404", "500"])

/** One path segment in the router's pattern form: `[id]` -> `:id`, `[...s]` -> `:s+`, `[[...s]]` -> `:s*`. */
function convertSegment(seg: string): string {
  let m = /^\[\[\.\.\.(.+)\]\]$/.exec(seg)
  if (m) return `:${m[1]}*`
  m = /^\[\.\.\.(.+)\]$/.exec(seg)
  if (m) return `:${m[1]}+`
  m = /^\[(.+)\]$/.exec(seg)
  return m ? `:${m[1]}` : seg
}

const title = (s: string) => s.split(/[-_\s]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ")

/** Readable name: the last static segment, followed by the parameters after it; "Home" for the root. */
export function routeName(route: string): string {
  const segs = route.split("/").filter(Boolean)
  if (!segs.length) return "Home"
  let i = segs.length - 1
  while (i >= 0 && segs[i].startsWith(":")) i--
  const rest = segs.slice(i + 1)
  const head = i >= 0 ? title(segs[i]) : ""
  return [head, ...rest].filter(Boolean).join(" ").slice(0, DESIGN_SCAN_LIMITS.name)
}

const joinRoute = (segs: string[]) => (segs.length ? `/${segs.join("/")}` : "/")

export function extractNextRoutes(ctx: ScanContext): NextRoutesResult {
  const ignored = { parallel: 0, intercepting: 0, layouts: 0, handlers: 0 }
  const found: Array<{ app: AppRoot; route: string; file: string; kind: "next-app" | "next-pages" }> = []

  const underDir = (app: AppRoot, dir: string) =>
    ctx.files.filter((f) => f.path.startsWith(`${dir}/`) && ctx.appOf(f.path)?.id === app.id)

  for (const app of ctx.apps) {
    if (ctx.expired()) { ctx.coverage.truncated = true; ctx.warn("The time budget ran out while reading Next routes"); break }
    if (app.stacks.includes("next-app")) {
      for (const dir of app.next.appDirs) {
        for (const f of underDir(app, dir)) {
          try {
            const parts = f.path.slice(dir.length + 1).split("/")
            const base = parts.pop() as string
            if (parts.some((s) => s.startsWith("_"))) continue
            if (NON_ROUTE_RE.test(base)) continue
            if (LAYOUT_FILE_RE.test(base)) { ignored.layouts++; continue }
            if (HANDLER_FILE_RE.test(base)) { ignored.handlers++; continue }
            if (!PAGE_FILE_RE.test(base)) continue
            if (parts.some((s) => INTERCEPT_RE.test(s))) { ignored.intercepting++; continue }
            if (parts.some((s) => s.startsWith("@"))) { ignored.parallel++; continue }
            const segs = parts.filter((s) => !GROUP_RE.test(s)).map(convertSegment)
            found.push({ app, route: joinRoute(segs), file: f.path, kind: "next-app" })
          } catch (e) { ctx.warn(`Next route file ${f.path} skipped: ${(e as Error).message}`) }
        }
      }
    }
    if (app.stacks.includes("next-pages")) {
      for (const dir of app.next.pagesDirs) {
        for (const f of underDir(app, dir)) {
          try {
            const rel = f.path.slice(dir.length + 1)
            const base = rel.slice(rel.lastIndexOf("/") + 1)
            if (!PAGES_EXT_RE.test(base) || NON_ROUTE_RE.test(base)) continue
            const parts = rel.replace(PAGES_EXT_RE, "").split("/")
            if (parts[0] === "api") { ignored.handlers++; continue }
            if (parts.length === 1 && PAGES_SKIP.has(parts[0])) continue
            if (parts[parts.length - 1] === "index") parts.pop()
            found.push({ app, route: joinRoute(parts.map(convertSegment)), file: f.path, kind: "next-pages" })
          } catch (e) { ctx.warn(`Next route file ${f.path} skipped: ${(e as Error).message}`) }
        }
      }
    }
  }

  const perRoute = new Map<string, number>()
  for (const r of found) { const k = `${r.app.id}\u0000${r.route}`; perRoute.set(k, (perRoute.get(k) ?? 0) + 1) }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  let routes: ScanRoute[] = found.map((r) => ({
    id: scanId("route", r.app.id, r.file), app: r.app.id, route: r.route.slice(0, DESIGN_SCAN_LIMITS.route), file: r.file, kind: r.kind,
    confidence: (perRoute.get(`${r.app.id}\u0000${r.route}`) ?? 1) > 1 ? "medium" : "high", name: routeName(r.route),
  }))
  routes.sort((a, b) => cmp(a.app, b.app) || cmp(a.route, b.route) || cmp(a.file, b.file))
  if (routes.length > DESIGN_SCAN_LIMITS.routes) {
    routes = routes.slice(0, DESIGN_SCAN_LIMITS.routes)
    ctx.coverage.truncated = true
    ctx.warn(`More than ${DESIGN_SCAN_LIMITS.routes} routes: only the first ${DESIGN_SCAN_LIMITS.routes} were kept`)
  }
  return { routes, ignored }
}
