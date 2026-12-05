/**
 * Client apps: the packages that call the API with fetch, axios, ky, $fetch or the Hono RPC client, matched to the
 * endpoints by path shape. A call that cannot be matched to exactly one endpoint is counted, never guessed.
 */
import type * as T from "typescript"
import { posix, relative } from "node:path"
import {
  endpointSuffixMatch, LOGIC_LIMITS, normalizePath, pathShape, slug,
  type AppNode, type ClientCall, type CodeItem, type HttpMethod,
} from "../../../../shared/structure"
import { makeExternal } from "./flow-external"
import type { ExtractCtx } from "./types"
import { toPosix } from "./walk"

const FRAMEWORKS = ["react-native", "react", "vue", "svelte", "next", "nuxt", "expo", "solid-js", "angular", "@angular/core", "vite", "electron"]
const CLIENT_WORDS = /\b(fetch|axios|ky|\$fetch|ofetch|got|hc)\b/
const RPC_METHODS: Record<string, HttpMethod> = { $get: "GET", $post: "POST", $put: "PUT", $patch: "PATCH", $delete: "DELETE", $head: "HEAD", $options: "OPTIONS" }
const METHOD_SET = new Set<string>(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"])

export interface PackageJson { dir: string; json: Record<string, unknown> }

export interface ClientsResult {
  apps: AppNode[]
  clientCalls: ClientCall[]
}

export function extractClients(ctx: ExtractCtx, endpoints: CodeItem[], packages: PackageJson[], handlerFiles: Iterable<string>): ClientsResult {
  const { ts, ast, project } = ctx
  const ext = makeExternal({ ...ctx, warn: () => undefined })
  const rel = (file: string) => toPosix(relative(ctx.root, file))
  const pkgDirs = packages.map((p) => p.dir).sort((a, b) => b.length - a.length)
  const packageOf = (file: string): string | null => pkgDirs.find((d) => file === d || file.startsWith(`${d}/`)) ?? null
  const apiDirs = new Set<string>()
  for (const f of handlerFiles) { const d = packageOf(toPosix(f)); if (d) apiDirs.add(d) }
  // the root package.json owns every file that has no package of its own: it is an app only when no API lives in it
  const eps = endpoints.filter((e) => e.kind === "endpoint" && e.method && e.path)
  const shapeOf = new Map<string, { key: string; shape: string }[]>()
  for (const e of eps) {
    const list = shapeOf.get(e.method!) ?? []
    list.push({ key: e.key, shape: pathShape(e.path!) })
    shapeOf.set(e.method!, list)
  }

  function match(method: string, shape: string, absolute: boolean): string | null {
    const list = shapeOf.get(method) ?? []
    const exact = list.filter((e) => e.shape === shape)
    if (exact.length === 1) return exact[0]!.key
    if (exact.length > 1 || absolute) return null
    const clientKey = `endpoint:${method} ${shape}`
    const loose = list.filter((e) => endpointSuffixMatch(clientKey, e.key) || endpointSuffixMatch(e.key, clientKey))
    return loose.length === 1 ? loose[0]!.key : null
  }

  /** A url template to its path: origin, query and a leading dynamic base removed. */
  function pathOf(template: string, base: string | null): { path: string; absolute: boolean } | null {
    let url = template.trim()
    if (base && !/^(https?:)?\/\//i.test(url) && !url.startsWith("{")) url = `${base.replace(/\/+$/, "")}/${url.replace(/^\/+/, "")}`
    let absolute = false
    const origin = /^https?:\/\/[^/]*/i.exec(url)
    if (origin) { url = url.slice(origin[0].length) || "/"; absolute = !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(origin[0]) }
    url = url.replace(/^\{[^}]*\}(?=\/|$)/, "")
    url = url.split(/[?#]/)[0] ?? ""
    if (!url.startsWith("/")) url = `/${url}`
    if (url === "/" && !template.trim().endsWith("/")) return null
    return { path: url, absolute }
  }

  /** The Hono RPC call `client.api.v1.orders[':id'].$get(...)`. */
  function rpcCall(call: T.CallExpression): { method: HttpMethod; template: string } | null {
    const callee = ast.unwrap(call.expression)
    if (!ts.isPropertyAccessExpression(callee) || !RPC_METHODS[callee.name.text]) return null
    const segs: string[] = []
    let n: T.Node = ast.unwrap(callee.expression)
    for (let i = 0; i < 12; i++) {
      if (ts.isPropertyAccessExpression(n)) { segs.unshift(n.name.text); n = ast.unwrap(n.expression) }
      else if (ts.isElementAccessExpression(n)) {
        const k = project.constString(n.argumentExpression)
        segs.unshift(k ?? "{param}")
        n = ast.unwrap(n.expression)
      } else break
    }
    if (!ts.isIdentifier(n) || segs.length === 0) return null
    const d = project.resolveIdent(n, n.text)
    const init = d?.init && ast.unwrap(d.init)
    if (!init || !ts.isCallExpression(init)) return null
    const c = ast.unwrap(init.expression)
    if (!ts.isIdentifier(c) || c.text !== "hc") return null
    const path = "/" + segs.map((s) => normalizePath(s).slice(1)).join("/")
    return { method: RPC_METHODS[callee.name.text]!, template: path }
  }

  const calls = new Map<string, { app: string; call: ClientCall }[]>()
  const appInfo = new Map<string, { dir: string; json: Record<string, unknown> }>()
  const out: ClientCall[] = []
  for (const [file, sf] of project.files) {
    if (ctx.expired() || out.length >= LOGIC_LIMITS.clientCalls) break
    const dir = packageOf(file)
    if (!dir || apiDirs.has(dir) || !CLIENT_WORDS.test(sf.text)) continue
    const pkg = packages.find((p) => p.dir === dir)!
    const found: { method: string; template: string; base: string | null; node: T.Node }[] = []
    ast.walk(sf, (n) => {
      if (!ts.isCallExpression(n)) return
      const rpc = rpcCall(n)
      if (rpc) { found.push({ method: rpc.method, template: rpc.template, base: null, node: n }); return }
      const req = ext.requestOf(n)
      if (req?.template) found.push({ method: req.method, template: req.template, base: req.base, node: n })
    })
    for (const f of found) {
      if (!METHOD_SET.has(f.method)) continue
      const p = pathOf(f.template, f.base)
      if (!p) continue
      const shape = pathShape(p.path)
      const endpoint = match(f.method, shape, p.absolute)
      // an absolute external url that matches nothing is not our API: ignored, not counted
      if (p.absolute && !endpoint) continue
      const appKey = `app:${slug(posix.basename(dir)) || "app"}`
      if (!appInfo.has(appKey)) appInfo.set(appKey, { dir, json: pkg.json })
      out.push({
        app: appKey, method: f.method as HttpMethod, pathShape: shape.slice(0, 300), endpoint,
        evidence: [{ file: rel(file), line: ast.lineOf(f.node) }],
      })
      if (out.length >= LOGIC_LIMITS.clientCalls) break
    }
  }
  void calls

  const apps: AppNode[] = []
  for (const [key, info] of appInfo) {
    if (apps.length >= LOGIC_LIMITS.apps) break
    const deps = { ...(info.json.dependencies as object | undefined), ...(info.json.devDependencies as object | undefined) } as Record<string, unknown>
    const framework = FRAMEWORKS.find((f) => f in deps)
    const name = typeof info.json.name === "string" && info.json.name ? info.json.name : posix.basename(info.dir)
    apps.push({ key, name: name.slice(0, 120), dir: rel(info.dir) || ".", ...(framework ? { framework: framework.slice(0, 40) } : {}) })
  }
  return { apps, clientCalls: out.filter((c) => apps.some((a) => a.key === c.app)) }
}
