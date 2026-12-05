/**
 * Студия, custom providers: filling a request template. A template is a structure (a path, a query record, a JSON tree, multipart
 * fields), never a text blob that is parsed afterwards: a value lands inside one JSON string (or is one typed JSON value), one
 * encoded path segment or one query value, so a prompt cannot add a field, close a string or climb out of the path.
 *  - a JSON string that is exactly one placeholder takes the value's own type (a number, a boolean, a list of pictures);
 *    a value that is missing drops that key (or list item); {{x|default:5}} gives a missing value a fallback;
 *  - a string with text around its placeholders is built as text (a missing value is empty);
 *  - in a path every value is URL-encoded, and "." and ".." are refused (they would climb).
 */
import { parseTemplateString, type StudioCustomRequest, type TemplatePlaceholder } from "../../../../../shared/studio-custom-providers"
import { StudioFailure } from "../../errors"

export type Scalar = string | number | boolean
/** A file the request may carry: rendered as a data URL (default or |data_url) or as raw base64 (|b64). */
export interface FileVar { mime: string; bytes: Buffer }
export type VarValue = Scalar | Scalar[] | FileVar | FileVar[] | undefined
export type TemplateVars = Record<string, VarValue>
export type Rendered = Scalar | Scalar[] | undefined

const isFile = (value: unknown): value is FileVar => typeof value === "object" && value !== null && !Array.isArray(value) && "bytes" in value
const dataUrlOf = (file: FileVar): string => `data:${file.mime};base64,${file.bytes.toString("base64")}`

function typedLiteral(literal: string): Scalar {
  if (literal === "true") return true
  if (literal === "false") return false
  if (/^-?\d+(\.\d+)?$/.test(literal)) return Number(literal)
  return literal
}

function resolve(placeholder: TemplatePlaceholder, vars: TemplateVars): Rendered {
  const value: VarValue = Object.prototype.hasOwnProperty.call(vars, placeholder.name) ? vars[placeholder.name] : undefined
  let rendered: Rendered
  const filters = placeholder.filters
  const raw = filters.some((filter) => filter.kind === "b64")
  if (value === undefined) {
    const fallback = filters.find((filter) => filter.kind === "default")
    return fallback && fallback.kind === "default" ? typedLiteral(fallback.literal) : undefined
  }
  if (Array.isArray(value)) {
    rendered = (value as (Scalar | FileVar)[]).map((item) => (isFile(item) ? (raw ? item.bytes.toString("base64") : dataUrlOf(item)) : item)) as Scalar[]
  } else if (isFile(value)) {
    rendered = raw ? value.bytes.toString("base64") : dataUrlOf(value)
  } else rendered = value as Scalar
  if (filters.some((filter) => filter.kind === "int")) {
    const n = typeof rendered === "number" ? rendered : typeof rendered === "string" ? Number(rendered) : Number.NaN
    rendered = Number.isFinite(n) ? Math.trunc(n) : undefined
  }
  return rendered
}

const asText = (value: Rendered): string => (value === undefined ? "" : Array.isArray(value) ? value.join(",") : String(value))

/** One template string: the value's own type when it is a lone placeholder, text otherwise. */
export function renderValue(template: string, vars: TemplateVars): Rendered {
  const parsed = parseTemplateString(template)
  if (!parsed.ok) throw new StudioFailure("bad-request", `Bad template: ${parsed.error}`)
  const [only] = parsed.parts
  if (parsed.parts.length === 1 && only && "placeholder" in only) return resolve(only.placeholder, vars)
  return parsed.parts.map((part) => ("text" in part ? part.text : asText(resolve(part.placeholder, vars)))).join("")
}

const OMIT = Symbol("omit")

/** A JSON body template filled in. A missing value drops its key or list item. */
export function renderJson(template: unknown, vars: TemplateVars): unknown {
  const visit = (node: unknown): unknown => {
    if (typeof node === "string") {
      const value = renderValue(node, vars)
      return value === undefined ? OMIT : value
    }
    if (Array.isArray(node)) return node.map(visit).filter((item) => item !== OMIT)
    if (node && typeof node === "object") {
      const out: Record<string, unknown> = {}
      for (const [key, item] of Object.entries(node as Record<string, unknown>)) {
        const value = visit(item)
        if (value !== OMIT) out[key] = value
      }
      return out
    }
    return node
  }
  const rendered = visit(template)
  return rendered === OMIT ? null : rendered
}

/** A path template: every value encoded as one path segment piece. */
export function renderPath(template: string, vars: TemplateVars): string {
  const parsed = parseTemplateString(template)
  if (!parsed.ok) throw new StudioFailure("bad-request", `Bad template: ${parsed.error}`)
  return parsed.parts.map((part) => {
    if ("text" in part) return part.text
    const value = resolve(part.placeholder, vars)
    if (value === undefined) throw new StudioFailure("bad-request", `The request needs a value for ${part.placeholder.name}`)
    const text = asText(value)
    if (text === "." || text === ".." || text === "") throw new StudioFailure("bad-request", `The value for ${part.placeholder.name} cannot be used in a path`)
    return encodeURIComponent(text)
  }).join("")
}

export function renderQuery(query: Record<string, string> | undefined, vars: TemplateVars): [string, string][] {
  const out: [string, string][] = []
  for (const [name, template] of Object.entries(query ?? {})) {
    const value = renderValue(template, vars)
    if (value === undefined) continue
    const text = asText(value)
    if (text !== "") out.push([name, text])
  }
  return out
}

/** The request URL: base + path + query (+ the key when it travels in the query), kept on the base's origin and path. */
export function buildUrl(baseUrl: string, path: string, query: [string, string][], urlMax: number): URL {
  const base = new URL(baseUrl)
  let url: URL
  try {
    url = new URL(`${base.origin}${base.pathname.replace(/\/+$/, "")}${path}`)
  } catch {
    throw new StudioFailure("bad-request", "The request address could not be built")
  }
  const basePath = base.pathname.replace(/\/+$/, "")
  if (url.origin !== base.origin || (basePath !== "" && url.pathname !== basePath && !url.pathname.startsWith(`${basePath}/`))) {
    throw new StudioFailure("bad-request", "The request address left the provider's base address")
  }
  for (const [name, value] of query) url.searchParams.append(name, value)
  if (url.toString().length > urlMax) throw new StudioFailure("bad-request", "The request address is too long")
  return url
}

/** Names a request template uses (path, query, body, multipart parts). */
export function requestPlaceholders(request: Pick<StudioCustomRequest, "path" | "query" | "body">): Set<string> {
  const names = new Set<string>()
  const add = (value: string) => {
    const parsed = parseTemplateString(value)
    if (parsed.ok) for (const part of parsed.parts) if ("placeholder" in part) names.add(part.placeholder.name)
  }
  const walk = (node: unknown): void => {
    if (typeof node === "string") add(node)
    else if (Array.isArray(node)) node.forEach(walk)
    else if (node && typeof node === "object") Object.values(node as Record<string, unknown>).forEach(walk)
  }
  add(request.path)
  for (const value of Object.values(request.query ?? {})) add(value)
  if (request.body?.type === "json") walk(request.body.json)
  if (request.body?.type === "multipart") {
    for (const value of Object.values(request.body.fields)) add(value)
    if (request.body.file) names.add(request.body.file.from)
  }
  return names
}
