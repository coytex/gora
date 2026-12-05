/** A fake local Figma: the REST endpoints the client uses, the image and render downloads, and a Google Fonts css2 stand-in. No network beyond 127.0.0.1. */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import type { FigmaFileLike } from "../../../../shared/design-canvas/figma-import"
import type { FigmaVariablesMeta } from "../../../../shared/design-canvas/figma-source"

type FNode = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
export interface FakeFigmaOptions {
  file: FigmaFileLike
  variables?: FigmaVariablesMeta | null
  /** Image fills by imageRef. */
  images?: Record<string, Uint8Array>
  /** Figma's renders by node id. */
  renders?: Record<string, Uint8Array>
  /** The first N requests to `/v1` answer 429 (with `Retry-After: 1`). */
  rateLimit?: number
  /** `/nodes` with more ids than this answers 413. */
  maxIds?: number
  /** Families the css2 stand-in knows: font file bytes. */
  fonts?: Record<string, Uint8Array>
  fileKey?: string
  token?: string
}
export interface FakeFigma { base: string; host: string; requests: Array<{ path: string; query: string; token: string | null }>; close(): Promise<void> }

const BOARDS = new Set(["FRAME", "COMPONENT", "COMPONENT_SET", "INSTANCE"])
function shallow(n: FNode): FNode {
  if (BOARDS.has(n.type)) return { ...n, children: [] }
  return n.children ? { ...n, children: n.children.map(shallow) } : n
}
const walk = (n: FNode, f: (n: FNode) => void): void => { f(n); for (const c of n.children ?? []) walk(c, f) }

export async function startFakeFigma(o: FakeFigmaOptions): Promise<FakeFigma> {
  const requests: FakeFigma["requests"] = []
  let v1 = 0
  const key = o.fileKey ?? "FIXTUREKEY00"
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const u = new URL(req.url ?? "/", "http://x")
    const token = (req.headers["x-figma-token"] as string | undefined) ?? null
    requests.push({ path: u.pathname, query: u.search, token })
    const send = (status: number, body: unknown, type = "application/json", headers: Record<string, string> = {}) => { res.writeHead(status, { "content-type": type, ...headers }); res.end(typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body)) }
    const base = `http://${req.headers.host}`
    if (u.pathname.startsWith("/v1/")) {
      if (o.token && token !== o.token) return send(403, { status: 403, err: "Invalid token" })
      if (o.rateLimit && v1++ < o.rateLimit) return send(429, { status: 429 }, "application/json", { "retry-after": "1" })
      if (u.pathname === "/v1/me") return send(200, { id: "1", handle: "owner" })
      const fm = /^\/v1\/files\/([^/]+)(?:\/(nodes|images|variables\/local))?$/.exec(u.pathname)
      if (fm) {
        if (fm[1] !== key) return send(404, { status: 404, err: "Not found" })
        const doc = o.file.document as FNode
        if (!fm[2]) return send(200, { name: o.file.name, version: o.file.version ?? "1", document: { ...doc, children: (doc.children ?? []).map(shallow) }, components: o.file.components ?? {}, componentSets: o.file.componentSets ?? {}, styles: o.file.styles ?? {} })
        if (fm[2] === "nodes") {
          const ids = (u.searchParams.get("ids") ?? "").split(",").filter(Boolean)
          if (o.maxIds && ids.length > o.maxIds) return send(413, { status: 413, err: "Request too large" })
          const found: Record<string, FNode> = {}
          walk(doc, (n) => { if (ids.includes(String(n.id)) && !found[n.id]) found[n.id] = n })
          return send(200, { nodes: Object.fromEntries(ids.map((id) => [id, found[id] ? { document: found[id], components: o.file.components ?? {}, componentSets: o.file.componentSets ?? {}, styles: o.file.styles ?? {} } : null])) })
        }
        if (fm[2] === "images") return send(200, { meta: { images: Object.fromEntries(Object.keys(o.images ?? {}).map((r) => [r, `${base}/img/${r}`])) } })
        if (!o.variables) return send(403, { status: 403, err: "Limited by Figma plan" })
        return send(200, { meta: o.variables })
      }
      const im = /^\/v1\/images\/([^/]+)$/.exec(u.pathname)
      if (im) {
        const ids = (u.searchParams.get("ids") ?? "").split(",").filter(Boolean)
        return send(200, { images: Object.fromEntries(ids.map((id) => [id, o.renders?.[id] ? `${base}/render/${encodeURIComponent(id)}` : null])) })
      }
      return send(404, { status: 404 })
    }
    const img = /^\/img\/([^/]+)$/.exec(u.pathname)
    if (img && o.images?.[img[1]!]) return send(200, o.images[img[1]!]!, "image/png")
    const rd = /^\/render\/([^/]+)$/.exec(u.pathname)
    if (rd && o.renders?.[decodeURIComponent(rd[1]!)]) return send(200, o.renders[decodeURIComponent(rd[1]!)]!, "image/png")
    if (u.pathname === "/css2") {
      const fam = (u.searchParams.get("family") ?? "").split(":")[0]!.replace(/\+/g, " ")
      if (!o.fonts?.[fam]) return send(400, "Invalid family")
      const slug = encodeURIComponent(fam)
      return send(200, ["cyrillic", "latin", "vietnamese"].map((s) => `/* ${s} */\n@font-face {\n  font-family: '${fam}';\n  font-style: normal;\n  font-weight: 100 900;\n  font-display: swap;\n  src: url(${base}/font/${slug}-${s}.woff2) format('woff2');\n  unicode-range: U+0000-00FF;\n}`).join("\n"), "text/css")
    }
    const fn = /^\/font\/([^/]+?)-(?:cyrillic|latin|vietnamese)\.woff2$/.exec(u.pathname)
    if (fn && o.fonts?.[decodeURIComponent(fn[1]!)]) return send(200, o.fonts[decodeURIComponent(fn[1]!)]!, "font/woff2")
    return send(404, "no")
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  const port = (server.address() as AddressInfo).port
  return { base: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}`, requests, close: () => new Promise((r) => server.close(() => r())) }
}
