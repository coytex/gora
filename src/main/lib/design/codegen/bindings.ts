import type { Board } from "../../../../shared/design-canvas/model"
/**
 * The data layer of a generated screen: the endpoints a screen binds to, as typed TanStack Query hooks (`src/api/<resource>.ts`),
 * and the names the view and the container share. Conventions of the Gora layer of a node (model.ts `gora`):
 *   gora.bind = "endpoint:GET /api/orders"  + gora.data.list = "orders"    a list: the first child is the row template, the rest are samples
 *   gora.data.read = "title"  (inside a row)                               the text of that node is the row's field `title`
 *   gora.bind = "endpoint:GET /api/profile" + gora.data.read = "name"       a single object: the text is `data.profile?.name`
 *   gora.bind = "endpoint:POST /api/orders"                                 a button: calls the mutation (`actions.createOrder`)
 *   gora.go = "screen:web/cart"                                              a navigation (`go("/cart")`)
 * A bound endpoint that the structure plan has not built yet is generated as a stub with `TODO(server)`.
 */
import { camel, pascal } from "./jsx"

export interface Endpoint { method: string; path: string; ref: string }

/** `endpoint:POST /api/orders` to its parts, or null. */
export function parseEndpoint(bind: unknown): Endpoint | null {
  const m = /^(?:endpoint:\s*)?([A-Za-z]+)\s+(\/\S*)$/.exec((typeof bind === "string" ? bind : "").trim())
  return m && !m[2]!.startsWith("//") && !m[2]!.includes("\\") ?  { method: m[1]!.toUpperCase(), path: m[2]!, ref: `${m[1]!.toUpperCase()} ${m[2]!}` } : null
}
const isParam = (seg: string): boolean => seg.startsWith(":") || seg.startsWith("[") || seg.startsWith("{")
const segments = (path: string): string[] => path.split("/").filter(Boolean).filter((s) => s !== "api")
const singular = (w: string): string => (/ies$/.test(w) ? w.replace(/ies$/, "y") : /(ss|us)$/.test(w) ? w : /s$/.test(w) ? w.slice(0, -1) : w)

/** The resource of an endpoint: its last fixed path segment (`/api/orders/:id` is `orders`). */
export const resourceOf = (e: Endpoint): string => camel(segments(e.path).filter((s) => !isParam(s)).pop() ?? "root")

/** Hook and action names: GET list `useOrders`, GET one `useOrder`, POST `useCreateOrder`, PUT/PATCH `useUpdateOrder`, DELETE `useDeleteOrder`. */
export function hookNameOf(e: Endpoint): string {
  const segs = segments(e.path)
  const last = segs.filter((s) => !isParam(s)).pop() ?? "root"
  const one = segs.length > 0 && isParam(segs[segs.length - 1]!)
  if (e.method === "GET") return `use${pascal(one ? singular(last) : last)}`
  const verb = e.method === "POST" ? "Create" : e.method === "DELETE" ? "Delete" : e.method === "PUT" || e.method === "PATCH" ? "Update" : pascal(e.method.toLowerCase())
  return `use${verb}${pascal(singular(last))}`
}
/** The action id of a mutation (`createOrder`), what the view's `actions` prop is keyed by. */
export const actionNameOf = (e: Endpoint): string => { const h = hookNameOf(e); return h.charAt(3).toLowerCase() + h.slice(4) }
export const rowTypeOf = (resource: string): string => `${pascal(resource)}Row`

export interface DataUse {
  /** The id in the view's `data` prop (`orders`). */
  id: string
  endpoint: Endpoint
  kind: "list" | "object"
  fields: Set<string>
}
export interface ActionUse { name: string; endpoint: Endpoint }

export interface ApiFileInput { resource: string; reads: DataUse[]; actions: ActionUse[]; planned: ReadonlySet<string> }

/** `src/api/client.ts`: the one fetch wrapper (base address from the environment). */
export const API_CLIENT = `// @gora-generated: the request helpers of the generated hooks
const base = (typeof process !== "undefined" ? process.env.NEXT_PUBLIC_API_URL : undefined) ?? ""

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(\`\${base}\${path}\`, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })
  if (!res.ok) throw new Error(\`\${method} \${path}: \${res.status}\`)
  return (res.status === 204 ? undefined : await res.json()) as T
}
`

/** The text of `src/api/<resource>.ts`. */
export function apiFile(input: ApiFileInput): string {
  const lines: string[] = ["// @gora-generated: typed hooks for the endpoints the designed screens bind to (regenerate, do not edit)", `import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"`, `import { request } from "./client"`, ""]
  const fields = new Set<string>()
  for (const r of input.reads) for (const f of r.fields) fields.add(f)
  if (fields.size) lines.push(`export interface ${rowTypeOf(input.resource)} {`, ...[...fields].sort().map((f) => `  ${f}?: string`), "}", "")
  const seen = new Set<string>()
  for (const r of input.reads) {
    const name = hookNameOf(r.endpoint)
    if (seen.has(name)) continue
    seen.add(name)
    const type = fields.size ? (r.kind === "list" ? `${rowTypeOf(input.resource)}[]` : rowTypeOf(input.resource)) : "unknown"
    const todo = input.planned.has(r.endpoint.ref) ? "// TODO(server): this request is planned, the server task has not built it yet\n" : ""
    lines.push(`${todo}export function ${name}() {`, `  return useQuery<${type}>({ queryKey: [${JSON.stringify(input.resource)}], queryFn: () => request<${type}>("GET", ${JSON.stringify(r.endpoint.path)}) })`, "}", "")
  }
  for (const a of input.actions) {
    const name = `use${a.name.charAt(0).toUpperCase()}${a.name.slice(1)}`
    if (seen.has(name)) continue
    seen.add(name)
    const todo = input.planned.has(a.endpoint.ref) ? "// TODO(server): this request is planned, the server task has not built it yet\n" : ""
    lines.push(`${todo}export function ${name}() {`, "  const client = useQueryClient()", `  return useMutation({ mutationFn: (body?: unknown) => request<unknown>(${JSON.stringify(a.endpoint.method)}, ${JSON.stringify(a.endpoint.path)}, body), onSuccess: () => client.invalidateQueries({ queryKey: [${JSON.stringify(input.resource)}] }) })`, "}", "")
  }
  return `${lines.join("\n").trimEnd()}\n`
}

/**
 * The canvas links core (src/shared/design-canvas/links.ts) writes `gora.bind` as an object {kind, endpoint, data, path, item ...};
 * the emitter reads the older flat shape (`gora.bind` = request key, `gora.data.list|read|id`). The document is converted once, here,
 * so both shapes generate the same code. A string bind is left as it is.
 */
export function flattenBinds<T extends { boards: Board[] }>(doc: T): T {
  let any = false
  const boards = doc.boards.map((board) => {
    let touched = false
    const nodes = board.nodes.map((n) => {
      const bind = n.gora?.bind
      // the canvas tool writes a bare field name (bind=title) for a text of a list row: that is the row field the emitter calls data.read
      if (typeof bind === "string" && /^[A-Za-z_][A-Za-z0-9_.]*$/.test(bind) && !/^(GET|POST|PUT|PATCH|DELETE)$/i.test(bind)) {
        touched = true
        const gora: Record<string, unknown> = { ...n.gora, data: { ...(n.gora?.data ?? {}), read: bind } }
        delete gora.bind
        return { ...n, gora } as typeof n
      }
      if (!bind || typeof bind !== "object") return n
      touched = true
      const data: Record<string, unknown> = { ...(n.gora?.data ?? {}) }
      const row = typeof bind.item === "string" && bind.item ? bind.item : typeof bind.path === "string" && bind.path ? bind.path : undefined
      const gora: Record<string, unknown> = { ...n.gora }
      if (bind.kind === "list") { if (bind.data) { data.list = bind.data; data.id = data.id ?? bind.data } }
      else if ((bind.kind === "value" || bind.kind === "field") && row) {
        data.read = row
        if (bind.data) data.id = bind.data
        if (!bind.endpoint || bind.item) { delete gora.bind; gora.data = data; return { ...n, gora } as typeof n }
      }
      if (bind.endpoint) gora.bind = bind.endpoint
      else delete gora.bind
      gora.data = data
      return { ...n, gora } as typeof n
    })
    if (!touched) return board
    any = true
    return { ...board, nodes }
  })
  return any ? { ...doc, boards } : doc
}
