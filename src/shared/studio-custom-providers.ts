/**
 * Студия: custom providers that agents (or the owner) add as DATA. This file is the contract of that feature between the server
 * (main/lib/studio/custom-providers.ts, adapters/custom/**, the `studio` router) and the renderer / the agent tools.
 *
 * A provider is a declarative spec, never code:
 *  - an https base URL, an auth scheme that names a key slot (the key itself is entered by the owner and never leaves the server);
 *  - per operation (image, video, speech, music, sfx, transcript) either the "openai-compatible" shape or an "http-recipe":
 *    a request template (method, path, query, static headers, JSON or multipart body with typed {{placeholders}}), optional
 *    polling (status path, done / failed values), cancel, and how to read the result (JSONPath subset, no eval);
 *  - models (a static list and / or a list endpoint mapped with JSONPath) with declared prices.
 * Templates are structures, not text: a placeholder is replaced inside one JSON string leaf (or one path segment, encoded), so a
 * prompt can never break out of its field. See docs/studio/custom-providers.md for the whole picture.
 */
import { z } from "zod"
import { isPrivateAddress } from "./push-endpoint"
import { parseJsonPath } from "./studio-jsonpath"
import {
  STUDIO_AUDIO_FORMATS, STUDIO_CUSTOM_PREFIX, type StudioAudioKind, type StudioCustomProviderState, type StudioError, type StudioKind,
  type StudioProviderPreset,
} from "./studio"

// ---- limits ----

export const STUDIO_CUSTOM_LIMITS = {
  /** Providers kept at all, and awaiting the owner's answer at once (an agent cannot flood the owner with cards). */
  providersMax: 20,
  pendingMax: 5,
  specBytesMax: 64 * 1024,
  labelMax: 60,
  urlMax: 300,
  pathMax: 300,
  /** The whole request URL after substitution. */
  urlBuiltMax: 8000,
  modelsMax: 100,
  modelListsMax: 6,
  templateNodesMax: 400,
  templateDepthMax: 8,
  templateStringMax: 4000,
  headersMax: 8,
  queryMax: 12,
  refMax: 6,
  refValueMax: 2000,
  statusValuesMax: 8,
  rateLimitMax: 120,
  rateLimitDefault: 30,
  keyMax: 500,
  keyMin: 8,
  pollIntervalMinMs: 1000,
  pollIntervalMaxMs: 60_000,
  pollTimeoutMinMs: 10_000,
  pollTimeoutMaxMs: 60 * 60_000,
  filesMax: 8,
} as const

// ---- ids ----

/** The id inside a spec: lowercase letters, digits and dashes, 3–40 characters. The provider id Студия uses is `custom:<id>`. */
export const STUDIO_CUSTOM_ID_RE = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/
export const customProviderId = (id: string): `custom:${string}` => `${STUDIO_CUSTOM_PREFIX}${id}`
export const customIdOf = (providerId: string): string => (providerId.startsWith(STUDIO_CUSTOM_PREFIX) ? providerId.slice(STUDIO_CUSTOM_PREFIX.length) : providerId)

// ---- operations ----

export const STUDIO_CUSTOM_OPERATIONS = ["image", "video", "speech", "music", "sfx", "transcript"] as const
export type StudioCustomOperation = (typeof STUDIO_CUSTOM_OPERATIONS)[number]
export const studioCustomOperationSchema = z.enum(STUDIO_CUSTOM_OPERATIONS)

export const kindOfOperation = (operation: StudioCustomOperation): StudioKind =>
  operation === "speech" || operation === "music" || operation === "sfx" ? "audio" : operation
export const audioKindOfOperation = (operation: StudioCustomOperation): StudioAudioKind | null =>
  operation === "speech" || operation === "music" || operation === "sfx" ? operation : null
/** The operation a model of this kind (and audio kind) is served by. */
export const operationOf = (kind: StudioKind, audioKind: StudioAudioKind | null): StudioCustomOperation =>
  kind === "audio" ? (audioKind ?? "speech") : kind
/** Operations the "openai-compatible" shape covers; the rest need an http-recipe. */
export const OPENAI_COMPATIBLE_OPERATIONS: readonly StudioCustomOperation[] = ["image", "speech", "transcript"]

// ---- templates ----

/** Values a template may name. `ref.<name>` (a value saved from the submit answer) is allowed in poll and cancel requests only. */
export const TEMPLATE_VARS = [
  "prompt", "model", "aspect_ratio", "resolution", "width", "height", "duration", "count", "seed", "audio", "voice", "language", "speed",
  "instructions", "lyrics", "instrumental", "format", "timestamps", "diarize", "input_image", "input_images", "input_audio",
] as const
export type TemplateVar = (typeof TEMPLATE_VARS)[number]
/** Files go into a JSON body (as base64) or a multipart part, never into a path or a query. */
const FILE_VARS = new Set<string>(["input_image", "input_images", "input_audio"])
const REF_VAR_RE = /^ref\.([a-z][a-z0-9_]{0,30})$/

export type TemplateFilter = { kind: "default"; literal: string } | { kind: "b64" } | { kind: "data_url" } | { kind: "int" }
export interface TemplatePlaceholder { name: string; filters: TemplateFilter[] }
export type TemplatePart = { text: string } | { placeholder: TemplatePlaceholder }
export type TemplateParse = { ok: true; parts: TemplatePart[] } | { ok: false; error: string }

/** `{{prompt}}`, `{{duration|default:5}}`, `{{input_audio|b64}}`, `{{input_image|data_url}}`, `{{seed|int}}`. */
export function parseTemplateString(source: string): TemplateParse {
  const parts: TemplatePart[] = []
  let at = 0
  while (at < source.length) {
    const open = source.indexOf("{{", at)
    const stray = source.indexOf("}}", at)
    if (open < 0) {
      if (stray >= 0) return { ok: false, error: "A }} without a {{" }
      parts.push({ text: source.slice(at) })
      break
    }
    if (stray >= 0 && stray < open) return { ok: false, error: "A }} without a {{" }
    if (open > at) parts.push({ text: source.slice(at, open) })
    const close = source.indexOf("}}", open + 2)
    if (close < 0) return { ok: false, error: "A {{ is not closed" }
    const inner = source.slice(open + 2, close)
    const [rawName, ...rawFilters] = inner.split("|")
    const name = (rawName ?? "").trim()
    if (!(TEMPLATE_VARS as readonly string[]).includes(name) && !REF_VAR_RE.test(name)) return { ok: false, error: `Unknown placeholder {{${name}}}` }
    const filters: TemplateFilter[] = []
    for (const raw of rawFilters) {
      const filter = raw.trim()
      if (filter.startsWith("default:")) {
        const literal = filter.slice("default:".length)
        if (literal.length > 100) return { ok: false, error: "A default value is at most 100 characters" }
        filters.push({ kind: "default", literal })
      } else if (filter === "b64" || filter === "data_url" || filter === "int") filters.push({ kind: filter })
      else return { ok: false, error: `Unknown filter "${filter}" (default:…, b64, data_url, int)` }
    }
    for (const filter of filters) {
      if ((filter.kind === "b64" || filter.kind === "data_url") && !FILE_VARS.has(name)) return { ok: false, error: `|${filter.kind} applies to input_image, input_images and input_audio only` }
    }
    parts.push({ placeholder: { name, filters } })
    at = close + 2
  }
  return { ok: true, parts }
}

export type TemplateContext = "path" | "query" | "body" | "field"

function placeholderIssues(parts: TemplatePart[], context: TemplateContext, allowRef: boolean): string[] {
  const issues: string[] = []
  for (const part of parts) {
    if (!("placeholder" in part)) continue
    const { name } = part.placeholder
    if (REF_VAR_RE.test(name) && !allowRef) issues.push(`{{${name}}} can only be used in poll and cancel requests`)
    if (FILE_VARS.has(name) && (context === "path" || context === "query" || context === "field")) issues.push(`{{${name}}} can only be used in a JSON body`)
  }
  return issues
}

export function templatePlaceholders(source: string): TemplatePlaceholder[] {
  const parsed = parseTemplateString(source)
  return parsed.ok ? parsed.parts.flatMap((part) => ("placeholder" in part ? [part.placeholder] : [])) : []
}

const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"])
const CONTROL_RE = /[\u0000-\u001f\u007f]/

/** Problems with a JSON body template; also reports the placeholders it uses. */
export function jsonTemplateIssues(value: unknown, allowRef: boolean, used: TemplatePlaceholder[] = []): string[] {
  const issues: string[] = []
  let nodes = 0
  const visit = (node: unknown, depth: number, where: string): void => {
    nodes += 1
    if (nodes > STUDIO_CUSTOM_LIMITS.templateNodesMax) { if (nodes === STUDIO_CUSTOM_LIMITS.templateNodesMax + 1) issues.push("The body template is too big"); return }
    if (depth > STUDIO_CUSTOM_LIMITS.templateDepthMax) { issues.push(`${where}: the body template is nested too deep`); return }
    if (node === null || typeof node === "boolean") return
    if (typeof node === "number") { if (!Number.isFinite(node)) issues.push(`${where}: not a finite number`); return }
    if (typeof node === "string") {
      if (node.length > STUDIO_CUSTOM_LIMITS.templateStringMax) { issues.push(`${where}: a string is longer than ${STUDIO_CUSTOM_LIMITS.templateStringMax} characters`); return }
      const parsed = parseTemplateString(node)
      if (!parsed.ok) { issues.push(`${where}: ${parsed.error}`); return }
      issues.push(...placeholderIssues(parsed.parts, "body", allowRef).map((issue) => `${where}: ${issue}`))
      for (const part of parsed.parts) if ("placeholder" in part) used.push(part.placeholder)
      return
    }
    if (Array.isArray(node)) { node.forEach((item, index) => visit(item, depth + 1, `${where}[${index}]`)); return }
    if (typeof node === "object") {
      for (const [key, item] of Object.entries(node as Record<string, unknown>)) {
        if (FORBIDDEN_JSON_KEYS.has(key)) { issues.push(`${where}: the key "${key}" is not allowed`); continue }
        if (key.length === 0 || key.length > 100 || key.includes("{{") || key.includes("}}")) { issues.push(`${where}: a key is empty, too long or holds a placeholder`); continue }
        visit(item, depth + 1, `${where}.${key}`)
      }
      return
    }
    issues.push(`${where}: not JSON`)
  }
  visit(value, 0, "body")
  return issues
}

// ---- hosts and urls ----

/** The reason a URL may not be a provider's base URL, or null. DNS is checked on the server, at validation and at every request. */
export function customUrlProblem(raw: string): string | null {
  let url: URL
  try { url = new URL(raw) } catch { return "Not a valid URL" }
  if (url.protocol !== "https:") return "Only https URLs are allowed"
  if (url.username || url.password) return "A URL with a user name or password is not allowed"
  if (url.search || url.hash) return "A base URL has no query or fragment"
  if (url.port && url.port !== "443") return "Only the default https port is allowed"
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "")
  if (host.includes(":") || /^[\d.]+$/.test(host)) return "Use a host name, not an IP address"
  if (isPrivateAddress(host)) return "That address is on a private network"
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan") || !host.includes(".")) return "That host name is on a private network"
  if (CONTROL_RE.test(raw) || /\s/.test(raw)) return "A URL has no spaces or control characters"
  return null
}

const httpsUrl = (max = STUDIO_CUSTOM_LIMITS.urlMax) => z.string().trim().max(max).superRefine((value, ctx) => {
  const problem = customUrlProblem(value)
  if (problem) ctx.addIssue({ code: "custom", message: problem })
})

/** A plain https page (homepage, where to get a key): the same host rules, but a query is fine. */
const linkUrl = z.string().trim().max(STUDIO_CUSTOM_LIMITS.urlMax).superRefine((value, ctx) => {
  let url: URL
  try { url = new URL(value) } catch { ctx.addIssue({ code: "custom", message: "Not a valid URL" }); return }
  if (url.protocol !== "https:" || url.username || url.password) ctx.addIssue({ code: "custom", message: "Only plain https links are allowed" })
})

/** The `origin + path` a base URL stands for, without a trailing slash. */
export const normalizeCustomBaseUrl = (value: string): string => {
  const url = new URL(value)
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`
}

// ---- schema pieces ----

const printable = (max: number, min = 1) => z.string().trim().min(min).max(max).refine((value) => !CONTROL_RE.test(value), "No control characters")
const shortText = (max: number) => z.string().trim().min(1).max(max)

const PATH_TEMPLATE_RE = /^\/[A-Za-z0-9\-._~!$&'()*+,;=:@%/{}|]*$/

function pathTemplateIssues(value: string, allowRef: boolean): string[] {
  const parsed = parseTemplateString(value)
  if (!parsed.ok) return [parsed.error]
  const issues = placeholderIssues(parsed.parts, "path", allowRef)
  const staticText = parsed.parts.map((part) => ("text" in part ? part.text : "\u0000")).join("")
  if (!staticText.startsWith("/")) issues.push("A path starts with /")
  if (staticText.includes("?") || staticText.includes("#")) issues.push("A path has no query or fragment: use the query field")
  if (/(^|\/)\.{1,2}(\/|$)/.test(staticText) || staticText.includes("\\") || staticText.includes("//") || /%2e|%2f|%5c/i.test(staticText)) issues.push("A path has no . or .. segments, double slashes or encoded dots and slashes")
  if (CONTROL_RE.test(staticText.replace(/\u0000/g, ""))) issues.push("A path has no control characters")
  if (!PATH_TEMPLATE_RE.test(value.replace(/\{\{[^}]*\}\}/g, "x"))) issues.push("A path has characters that are not allowed")
  return issues
}

const pathTemplate = (allowRef: boolean) => z.string().min(1).max(STUDIO_CUSTOM_LIMITS.pathMax).superRefine((value, ctx) => {
  for (const message of pathTemplateIssues(value, allowRef)) ctx.addIssue({ code: "custom", message })
})

const jsonPathSchema = z.string().max(200).superRefine((value, ctx) => {
  const parsed = parseJsonPath(value)
  if (!parsed.ok) ctx.addIssue({ code: "custom", message: parsed.error })
})

/** Headers an agent must never set: the key travels in `auth`, the rest belongs to the transport. */
const FORBIDDEN_HEADERS = new Set([
  "authorization", "proxy-authorization", "cookie", "set-cookie", "host", "content-length", "content-type", "transfer-encoding", "connection", "upgrade", "te",
  "trailer", "expect", "origin", "referer", "forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "via", "keep-alive", "accept-encoding",
])
const HEADER_NAME_RE = /^[A-Za-z0-9-]{1,60}$/
const QUERY_NAME_RE = /^[A-Za-z0-9_.\-[\]]{1,40}$/

const headerRecord = z.record(z.string(), z.string()).superRefine((record, ctx) => {
  const entries = Object.entries(record)
  if (entries.length > STUDIO_CUSTOM_LIMITS.headersMax) ctx.addIssue({ code: "custom", message: `At most ${STUDIO_CUSTOM_LIMITS.headersMax} headers` })
  for (const [name, value] of entries) {
    const lower = name.toLowerCase()
    if (!HEADER_NAME_RE.test(name)) ctx.addIssue({ code: "custom", message: `Bad header name "${name}"` })
    else if (FORBIDDEN_HEADERS.has(lower) || lower.startsWith("proxy-") || lower.startsWith("sec-")) ctx.addIssue({ code: "custom", message: `The header ${name} is set by Gora (the key goes in auth)` })
    if (value.length > 200 || CONTROL_RE.test(value) || value.includes("{{")) ctx.addIssue({ code: "custom", message: `The value of ${name} is a short plain text` })
  }
})

const queryRecord = (allowRef: boolean) => z.record(z.string(), z.string().max(STUDIO_CUSTOM_LIMITS.templateStringMax)).superRefine((record, ctx) => {
  const entries = Object.entries(record)
  if (entries.length > STUDIO_CUSTOM_LIMITS.queryMax) ctx.addIssue({ code: "custom", message: `At most ${STUDIO_CUSTOM_LIMITS.queryMax} query fields` })
  for (const [name, value] of entries) {
    if (!QUERY_NAME_RE.test(name)) ctx.addIssue({ code: "custom", message: `Bad query field name "${name}"` })
    const parsed = parseTemplateString(value)
    if (!parsed.ok) ctx.addIssue({ code: "custom", message: `${name}: ${parsed.error}` })
    else for (const message of placeholderIssues(parsed.parts, "query", allowRef)) ctx.addIssue({ code: "custom", message: `${name}: ${message}` })
  }
})

const multipartBody = (allowRef: boolean) => z.object({
  type: z.literal("multipart"),
  /** Text parts; each value is a template string. */
  fields: z.record(z.string(), z.string().max(STUDIO_CUSTOM_LIMITS.templateStringMax)).default({}),
  /** The one file part: the audio to transcribe, or the first reference image. */
  file: z.object({ field: z.string().regex(/^[A-Za-z0-9_.\-[\]]{1,40}$/), from: z.enum(["input_audio", "input_image"]), filename: z.string().regex(/^[A-Za-z0-9_.-]{1,60}$/).optional() }).strict().optional(),
}).strict().superRefine((body, ctx) => {
  const entries = Object.entries(body.fields)
  if (entries.length > 20) ctx.addIssue({ code: "custom", message: "At most 20 multipart fields" })
  for (const [name, value] of entries) {
    if (!QUERY_NAME_RE.test(name)) ctx.addIssue({ code: "custom", message: `Bad field name "${name}"` })
    const parsed = parseTemplateString(value)
    if (!parsed.ok) ctx.addIssue({ code: "custom", message: `${name}: ${parsed.error}` })
    else for (const message of placeholderIssues(parsed.parts, "field", allowRef)) ctx.addIssue({ code: "custom", message: `${name}: ${message}` })
  }
})

const jsonBody = (allowRef: boolean) => z.object({ type: z.literal("json"), json: z.unknown() }).strict().superRefine((body, ctx) => {
  for (const message of jsonTemplateIssues(body.json, allowRef)) ctx.addIssue({ code: "custom", message })
})

const requestSchema = (allowRef: boolean, methods: readonly [string, ...string[]]) => z.object({
  method: z.enum(methods as [string, ...string[]]),
  path: pathTemplate(allowRef),
  query: queryRecord(allowRef).optional(),
  headers: headerRecord.optional(),
  body: z.union([jsonBody(allowRef), multipartBody(allowRef)]).optional(),
}).strict().superRefine((request, ctx) => {
  if (request.body && (request.method === "GET" || request.method === "DELETE")) ctx.addIssue({ code: "custom", message: `A ${request.method} request has no body` })
})

const submitRequest = requestSchema(false, ["POST", "PUT", "GET"])
const pollRequest = requestSchema(true, ["GET", "POST"])
const cancelRequest = requestSchema(true, ["POST", "PUT", "DELETE"])

export type StudioCustomRequest = z.output<typeof submitRequest>

const refRecord = z.record(z.string().regex(/^[a-z][a-z0-9_]{0,30}$/), jsonPathSchema).superRefine((record, ctx) => {
  if (Object.keys(record).length > STUDIO_CUSTOM_LIMITS.refMax) ctx.addIssue({ code: "custom", message: `At most ${STUDIO_CUSTOM_LIMITS.refMax} saved values` })
})

const statusValues = z.array(printable(100)).min(1).max(STUDIO_CUSTOM_LIMITS.statusValuesMax)

const pollSchema = z.object({
  request: pollRequest,
  statusPath: jsonPathSchema,
  doneValues: statusValues,
  failedValues: z.array(printable(100)).max(STUDIO_CUSTOM_LIMITS.statusValuesMax).default([]),
  progressPath: jsonPathSchema.optional(),
  /** 1: the path gives 0..1; 100: it gives 0..100. */
  progressMax: z.union([z.literal(1), z.literal(100)]).default(1),
  intervalMs: z.number().int().min(STUDIO_CUSTOM_LIMITS.pollIntervalMinMs).max(STUDIO_CUSTOM_LIMITS.pollIntervalMaxMs).optional(),
  timeoutMs: z.number().int().min(STUDIO_CUSTOM_LIMITS.pollTimeoutMinMs).max(STUDIO_CUSTOM_LIMITS.pollTimeoutMaxMs).optional(),
}).strict()

const transcriptResult = z.object({
  textPath: jsonPathSchema,
  languagePath: jsonPathSchema.optional(),
  durationPath: jsonPathSchema.optional(),
  segments: z.object({
    itemsPath: jsonPathSchema,
    /** Relative to one item, e.g. "$.start". */
    startPath: jsonPathSchema, endPath: jsonPathSchema, textPath: jsonPathSchema, speakerPath: jsonPathSchema.optional(),
  }).strict().optional(),
}).strict()

const resultSchema = z.object({
  /** "bytes": the whole answer is the file (speech and sound servers). */
  responseType: z.enum(["json", "bytes"]).default("json"),
  /** Where the file URLs are (a string or a list of strings); Gora downloads them through its guarded downloader. */
  urlsPath: jsonPathSchema.optional(),
  /** Where base64 file data is (a string or a list); a data: URL prefix is fine. */
  base64Path: jsonPathSchema.optional(),
  transcript: transcriptResult.optional(),
  /** Where the provider's own error text is, in an error answer or a failed job. */
  errorPath: jsonPathSchema.optional(),
}).strict()

export const recipeSchema = z.object({
  submit: submitRequest,
  /** Values saved from the submit answer for polling and cancelling: name → JSONPath. */
  ref: refRecord.optional(),
  poll: pollSchema.optional(),
  cancel: cancelRequest.optional(),
  result: resultSchema,
}).strict()
export type StudioCustomRecipe = z.output<typeof recipeSchema>

/** What each shape of an operation sends and expects; for "openai-compatible" only these knobs exist. */
const operationSchema = z.discriminatedUnion("shape", [
  z.object({
    shape: z.literal("openai-compatible"),
    /** Images: ask for base64 ("b64_json"), for a URL ("url"), or send no response_format and take either ("auto"). */
    imageResponse: z.enum(["auto", "b64_json", "url"]).default("auto"),
    /** Transcription: a multipart upload (OpenAI) or a JSON body with the audio in base64 (OpenRouter). */
    transcriptionBody: z.enum(["multipart", "json-base64"]).default("multipart"),
  }).strict(),
  z.object({ shape: z.literal("http-recipe"), recipe: recipeSchema }).strict(),
])
export type StudioCustomOperationSpec = z.output<typeof operationSchema>

const PRICE_UNITS = ["image", "second", "minute", "kchars", "request"] as const
export const studioCustomPriceSchema = z.object({ unit: z.enum(PRICE_UNITS), usd: z.number().min(0).max(1000) }).strict()
export type StudioCustomPrice = z.output<typeof studioCustomPriceSchema>

const modelAttrs = z.object({
  imageInput: z.enum(["none", "optional", "required"]).optional(),
  maxInputImages: z.number().int().min(0).max(8).optional(),
  aspectRatios: z.array(shortText(12)).max(12).optional(),
  resolutions: z.array(shortText(16)).max(12).optional(),
  durations: z.array(z.number().int().min(1).max(600)).max(20).optional(),
  maxCount: z.number().int().min(1).max(4).optional(),
  audio: z.boolean().optional(),
  voices: z.array(z.object({ id: shortText(100), label: shortText(100), language: z.string().max(16).nullish() }).strict()).max(80).optional(),
  languages: z.array(shortText(16)).max(60).optional(),
  textMax: z.number().int().min(1).max(100_000).optional(),
  textTotalMax: z.number().int().min(1).max(100_000).optional(),
  lyrics: z.boolean().optional(),
  instrumental: z.boolean().optional(),
  instructions: z.boolean().optional(),
  speed: z.object({ min: z.number().min(0.1).max(10), max: z.number().min(0.1).max(10) }).strict().optional(),
  audioInput: z.enum(["none", "optional", "required"]).optional(),
  maxInputBytes: z.number().int().min(1024).max(500 * 1024 * 1024).optional(),
  maxInputSeconds: z.number().int().min(1).max(4 * 3600).optional(),
  timestamps: z.array(z.enum(["segments", "words"])).max(2).optional(),
  diarize: z.boolean().optional(),
  formats: z.array(z.enum(STUDIO_AUDIO_FORMATS)).max(4).optional(),
  durationMax: z.number().int().min(1).max(600).optional(),
  /** The price the spec DECLARES. It is unverified until the owner confirms it. */
  price: studioCustomPriceSchema.optional(),
}).strict()
export type StudioCustomModelAttrs = z.output<typeof modelAttrs>

const modelSpecSchema = modelAttrs.extend({
  id: printable(200),
  label: printable(100).optional(),
  description: z.string().trim().max(300).optional(),
  operation: studioCustomOperationSchema,
}).strict()
export type StudioCustomModelSpec = z.output<typeof modelSpecSchema>

/** A list endpoint: GET `path`, `itemsPath` selects the entries, the other paths are relative to one entry. */
const modelListSchema = z.object({
  operation: studioCustomOperationSchema,
  path: pathTemplate(false).refine((value) => !value.includes("{{"), "A model list path has no placeholders"),
  itemsPath: jsonPathSchema,
  idPath: jsonPathSchema,
  labelPath: jsonPathSchema.optional(),
  descriptionPath: jsonPathSchema.optional(),
  /** Keep only entries where `filterPath` equals `filterEquals`. */
  filterPath: jsonPathSchema.optional(),
  filterEquals: z.union([z.string().max(100), z.number(), z.boolean()]).optional(),
  /** What every listed model gets (capabilities, the declared price). */
  defaults: modelAttrs.default({}),
  limit: z.number().int().min(1).max(200).default(100),
}).strict()
export type StudioCustomModelList = z.output<typeof modelListSchema>

const authSchema = z.discriminatedUnion("scheme", [
  z.object({ scheme: z.literal("bearer") }).strict(),
  z.object({ scheme: z.literal("header"), name: z.string().regex(HEADER_NAME_RE), prefix: z.string().max(20).refine((value) => !CONTROL_RE.test(value)).default("") }).strict(),
  z.object({ scheme: z.literal("query"), name: z.string().regex(QUERY_NAME_RE) }).strict(),
])
export type StudioCustomAuth = z.output<typeof authSchema>

const testSchema = z.object({ path: pathTemplate(false).refine((value) => !value.includes("{{"), "A test path has no placeholders") }).strict()

export const STUDIO_CUSTOM_SCHEMA_VERSION = 1

function kindsOfOperations(operations: Partial<Record<StudioCustomOperation, unknown>>): StudioKind[] {
  const kinds = new Set<StudioKind>()
  for (const operation of STUDIO_CUSTOM_OPERATIONS) if (operations[operation]) kinds.add(kindOfOperation(operation))
  return [...kinds]
}

const OPERATION_PRICE_UNITS: Record<StudioCustomOperation, readonly string[]> = {
  image: ["image", "request"], video: ["second", "request"], speech: ["kchars", "request"], music: ["second", "minute", "request"], sfx: ["second", "request"], transcript: ["minute", "request"],
}

export const studioCustomSpecSchema = z.object({
  schemaVersion: z.literal(STUDIO_CUSTOM_SCHEMA_VERSION).default(STUDIO_CUSTOM_SCHEMA_VERSION),
  id: z.string().regex(STUDIO_CUSTOM_ID_RE, "3–40 characters: lowercase letters, digits and dashes, starting with a letter"),
  label: printable(STUDIO_CUSTOM_LIMITS.labelMax),
  homepage: linkUrl.nullish(),
  keyUrl: linkUrl.nullish(),
  /** A hint for the key field, e.g. "sk-…". */
  keyHint: z.string().trim().max(60).default(""),
  baseUrl: httpsUrl().transform(normalizeCustomBaseUrl),
  auth: authSchema,
  /** The name of the key slot the owner fills in. */
  keySlot: z.string().regex(/^[a-z][a-z0-9_]{0,30}$/).default("api_key"),
  operations: z.object({
    image: operationSchema.optional(), video: operationSchema.optional(), speech: operationSchema.optional(),
    music: operationSchema.optional(), sfx: operationSchema.optional(), transcript: operationSchema.optional(),
  }).strict(),
  models: z.array(modelSpecSchema).max(STUDIO_CUSTOM_LIMITS.modelsMax).default([]),
  modelLists: z.array(modelListSchema).max(STUDIO_CUSTOM_LIMITS.modelListsMax).default([]),
  /** A cheap GET that proves the key works. Without it an openai-compatible provider is tested with GET /models. */
  test: testSchema.optional(),
  /** Requests per minute Gora sends to this provider in all (polling has its own, larger allowance). */
  rateLimitPerMinute: z.number().int().min(1).max(STUDIO_CUSTOM_LIMITS.rateLimitMax).default(STUDIO_CUSTOM_LIMITS.rateLimitDefault),
}).strict().superRefine((spec, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message })
  if (JSON.stringify(spec).length > STUDIO_CUSTOM_LIMITS.specBytesMax) issue([], `The spec is larger than ${STUDIO_CUSTOM_LIMITS.specBytesMax / 1024} KB`)
  const declared = STUDIO_CUSTOM_OPERATIONS.filter((operation) => spec.operations[operation])
  if (declared.length === 0) issue(["operations"], "Declare at least one operation")
  for (const operation of declared) {
    const op = spec.operations[operation]!
    const path = ["operations", operation]
    if (op.shape === "openai-compatible") {
      if (!OPENAI_COMPATIBLE_OPERATIONS.includes(operation)) issue(path, `${operation} has no openai-compatible shape: use an http-recipe`)
      continue
    }
    const { recipe } = op
    // What the request must carry.
    const body = recipe.submit.body
    const used: TemplatePlaceholder[] = []
    if (body?.type === "json") jsonTemplateIssues(body.json, false, used)
    else if (body?.type === "multipart") for (const value of Object.values(body.fields)) used.push(...templatePlaceholders(value))
    for (const value of Object.values(recipe.submit.query ?? {})) used.push(...templatePlaceholders(value))
    used.push(...templatePlaceholders(recipe.submit.path))
    const names = new Set(used.map((placeholder) => placeholder.name))
    if (operation === "transcript") {
      if (!names.has("input_audio") && body?.type !== "multipart") issue([...path, "recipe", "submit"], "A transcription request must send the audio ({{input_audio}} in a JSON body or a multipart file part)")
      if (body?.type === "multipart" && !body.file) issue([...path, "recipe", "submit", "body"], "A multipart transcription request needs a file part")
      if (!recipe.result.transcript) issue([...path, "recipe", "result"], "A transcription needs result.transcript")
    } else {
      if (!names.has("prompt")) issue([...path, "recipe", "submit"], "The request never sends {{prompt}}")
      if (!recipe.result.urlsPath && !recipe.result.base64Path && recipe.result.responseType !== "bytes") issue([...path, "recipe", "result"], "Say where the file is: urlsPath, base64Path or responseType \"bytes\"")
    }
    if (recipe.result.responseType === "bytes" && (recipe.poll || operation === "transcript")) issue([...path, "recipe", "result"], "responseType \"bytes\" fits a synchronous request only")
    // Polling: every saved value it reads is declared, and there is something to read.
    if (recipe.poll) {
      const refs = new Set(Object.keys(recipe.ref ?? {}))
      if (refs.size === 0) issue([...path, "recipe", "ref"], "Polling needs ref: the values to keep from the submit answer (e.g. the job id)")
      const polled: TemplatePlaceholder[] = [...templatePlaceholders(recipe.poll.request.path)]
      for (const value of Object.values(recipe.poll.request.query ?? {})) polled.push(...templatePlaceholders(value))
      if (recipe.poll.request.body?.type === "json") jsonTemplateIssues(recipe.poll.request.body.json, true, polled)
      if (recipe.cancel) {
        polled.push(...templatePlaceholders(recipe.cancel.path))
        for (const value of Object.values(recipe.cancel.query ?? {})) polled.push(...templatePlaceholders(value))
        if (recipe.cancel.body?.type === "json") jsonTemplateIssues(recipe.cancel.body.json, true, polled)
      }
      for (const placeholder of polled) {
        const match = REF_VAR_RE.exec(placeholder.name)
        if (match && !refs.has(match[1]!)) issue([...path, "recipe", "poll"], `{{${placeholder.name}}} is not saved by ref`)
      }
      if (!templatePlaceholders(recipe.poll.request.path).some((p) => REF_VAR_RE.test(p.name)) && !Object.values(recipe.poll.request.query ?? {}).some((v) => templatePlaceholders(v).some((p) => REF_VAR_RE.test(p.name))) && recipe.poll.request.body?.type !== "json") {
        issue([...path, "recipe", "poll"], "The poll request must use a saved value ({{ref.id}}) to name the job")
      }
    } else if (recipe.cancel) issue([...path, "recipe", "cancel"], "cancel needs poll")
    else if (recipe.ref) issue([...path, "recipe", "ref"], "ref is for polling: add poll or remove ref")
  }
  // Models: they belong to a declared operation, ids are unique, there is something to offer.
  const seen = new Set<string>()
  spec.models.forEach((model, index) => {
    if (!spec.operations[model.operation]) issue(["models", index, "operation"], `${model.operation} is not declared in operations`)
    const key = `${model.operation}:${model.id}`
    if (seen.has(key)) issue(["models", index, "id"], `Model ${model.id} is listed twice`)
    seen.add(key)
    if (model.price && !OPERATION_PRICE_UNITS[model.operation].includes(model.price.unit)) issue(["models", index, "price", "unit"], `${model.operation} is priced per ${OPERATION_PRICE_UNITS[model.operation].join(" or ")}`)
    if (model.speed && model.speed.min > model.speed.max) issue(["models", index, "speed"], "speed.min is above speed.max")
  })
  spec.modelLists.forEach((list, index) => {
    if (!spec.operations[list.operation]) issue(["modelLists", index, "operation"], `${list.operation} is not declared in operations`)
    const price = list.defaults.price
    if (price && !OPERATION_PRICE_UNITS[list.operation].includes(price.unit)) issue(["modelLists", index, "defaults", "price", "unit"], `${list.operation} is priced per ${OPERATION_PRICE_UNITS[list.operation].join(" or ")}`)
    if ((list.filterPath === undefined) !== (list.filterEquals === undefined)) issue(["modelLists", index], "filterPath and filterEquals go together")
  })
  for (const operation of declared) {
    if (!spec.models.some((model) => model.operation === operation) && !spec.modelLists.some((list) => list.operation === operation)) issue(["operations", operation], `${operation} has no model: add one to models or a modelLists entry`)
  }
  if (spec.auth.scheme === "header" && FORBIDDEN_HEADERS.has(spec.auth.name.toLowerCase()) && spec.auth.name.toLowerCase() !== "authorization") issue(["auth", "name"], "That header name is reserved")
})

export type StudioCustomProviderSpec = z.output<typeof studioCustomSpecSchema>
export type StudioCustomProviderSpecInput = z.input<typeof studioCustomSpecSchema>

export interface StudioCustomIssue { path: string; message: string }

export type StudioCustomParse = { ok: true; spec: StudioCustomProviderSpec } | { ok: false; issues: StudioCustomIssue[] }

/** Parses and checks a spec (shape, limits, templates, JSONPath). Hosts are checked against DNS on the server (`validate`). */
export function parseCustomProviderSpec(input: unknown): StudioCustomParse {
  const parsed = studioCustomSpecSchema.safeParse(input)
  if (parsed.success) return { ok: true, spec: parsed.data }
  return { ok: false, issues: parsed.error.issues.slice(0, 30).map((issue) => ({ path: issue.path.join(".") || "(spec)", message: issue.message })) }
}

export const customProviderKinds = (spec: Pick<StudioCustomProviderSpec, "operations">): StudioKind[] => kindsOfOperations(spec.operations)
export const customProviderOperations = (spec: Pick<StudioCustomProviderSpec, "operations">): StudioCustomOperation[] => STUDIO_CUSTOM_OPERATIONS.filter((operation) => spec.operations[operation])

// ---- prices ----

/** Every declared price, sorted, as one string: the owner's price confirmation holds while this string is unchanged. */
export function customPriceFingerprint(spec: Pick<StudioCustomProviderSpec, "models" | "modelLists">): string {
  const rows: string[] = []
  for (const model of spec.models) if (model.price) rows.push(`m|${model.operation}|${model.id}|${model.price.unit}|${model.price.usd}`)
  for (const list of spec.modelLists) if (list.defaults.price) rows.push(`l|${list.operation}|${list.path}|${list.defaults.price.unit}|${list.defaults.price.usd}`)
  return rows.sort().join("\n")
}
export const customDeclaresPrices = (spec: Pick<StudioCustomProviderSpec, "models" | "modelLists">): boolean => customPriceFingerprint(spec) !== ""

// ---- change classification ----

export type StudioCustomChange = "host" | "auth" | "operations" | "model-lists" | "test" | "rate-limit" | "models" | "prices" | "label" | "links"
/** Changes that move where requests go or what they carry: the owner must approve them again. */
export const MATERIAL_CUSTOM_CHANGES: readonly StudioCustomChange[] = ["host", "auth", "operations", "model-lists", "test", "rate-limit"]

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

export function diffCustomSpecs(previous: StudioCustomProviderSpec, next: StudioCustomProviderSpec): StudioCustomChange[] {
  const changes: StudioCustomChange[] = []
  if (previous.baseUrl !== next.baseUrl) changes.push("host")
  if (!same(previous.auth, next.auth) || previous.keySlot !== next.keySlot) changes.push("auth")
  if (!same(previous.operations, next.operations)) changes.push("operations")
  if (!same(previous.modelLists.map((list) => ({ ...list, defaults: { ...list.defaults, price: undefined } })), next.modelLists.map((list) => ({ ...list, defaults: { ...list.defaults, price: undefined } })))) changes.push("model-lists")
  if (!same(previous.test, next.test)) changes.push("test")
  if (next.rateLimitPerMinute > previous.rateLimitPerMinute) changes.push("rate-limit")
  const stripPrice = (models: StudioCustomModelSpec[]) => models.map((model) => ({ ...model, price: undefined }))
  if (!same(stripPrice(previous.models), stripPrice(next.models))) changes.push("models")
  if (customPriceFingerprint(previous) !== customPriceFingerprint(next)) changes.push("prices")
  if (previous.label !== next.label) changes.push("label")
  if (previous.homepage !== next.homepage || previous.keyUrl !== next.keyUrl || previous.keyHint !== next.keyHint) changes.push("links")
  return changes
}
export const isMaterialCustomChange = (changes: readonly StudioCustomChange[]): boolean => changes.some((change) => MATERIAL_CUSTOM_CHANGES.includes(change))

// ---- what the owner is asked to approve ----

export interface StudioCustomOperationSummary {
  operation: StudioCustomOperation
  shape: "openai-compatible" | "http-recipe"
  /** "POST api.example.com/v1/images" with placeholders left as they are; for an openai-compatible shape the endpoint it uses. */
  request: string
  /** What leaves Gora in the request: the prompt (or text), reference pictures, the recording to transcribe, other settings. */
  sends: ("prompt" | "images" | "audio-file" | "settings")[]
  async: boolean
}
export interface StudioCustomModelSummary { id: string | null; label: string; operation: StudioCustomOperation; price: StudioCustomPrice | null; fromList: boolean }
export interface StudioCustomApprovalSummary {
  host: string
  baseUrl: string
  kinds: StudioKind[]
  operations: StudioCustomOperationSummary[]
  models: StudioCustomModelSummary[]
  /** Where each model list comes from (a GET on the provider). */
  modelLists: { operation: StudioCustomOperation; url: string }[]
  keySlot: string
  authScheme: "bearer" | "header" | "query"
  authName: string | null
  /** Prices are declared by the spec's author, not checked: until the owner confirms them every paid call asks again. */
  pricesDeclared: boolean
  rateLimitPerMinute: number
}

const OPENAI_ENDPOINT: Record<string, string> = { image: "POST /images/generations", speech: "POST /audio/speech", transcript: "POST /audio/transcriptions" }

export function summarizeCustomSpec(spec: StudioCustomProviderSpec): StudioCustomApprovalSummary {
  const host = new URL(spec.baseUrl).host
  const operations: StudioCustomOperationSummary[] = customProviderOperations(spec).map((operation) => {
    const op = spec.operations[operation]!
    if (op.shape === "openai-compatible") {
      const sends: StudioCustomOperationSummary["sends"] = operation === "transcript" ? ["audio-file", "settings"] : operation === "speech" ? ["prompt", "settings"] : ["prompt", "settings"]
      return { operation, shape: op.shape, request: `${OPENAI_ENDPOINT[operation]} (${host}${new URL(spec.baseUrl).pathname.replace(/\/$/, "")})`, sends, async: false }
    }
    const { submit } = op.recipe
    const names = new Set<string>()
    const add = (value: string) => { for (const placeholder of templatePlaceholders(value)) names.add(placeholder.name) }
    add(submit.path)
    for (const value of Object.values(submit.query ?? {})) add(value)
    const used: TemplatePlaceholder[] = []
    if (submit.body?.type === "json") jsonTemplateIssues(submit.body.json, false, used)
    for (const placeholder of used) names.add(placeholder.name)
    if (submit.body?.type === "multipart") {
      for (const value of Object.values(submit.body.fields)) add(value)
      if (submit.body.file) names.add(submit.body.file.from)
    }
    const sends: StudioCustomOperationSummary["sends"] = []
    if (["prompt", "instructions", "lyrics"].some((name) => names.has(name))) sends.push("prompt")
    if (names.has("input_image") || names.has("input_images")) sends.push("images")
    if (names.has("input_audio")) sends.push("audio-file")
    if ([...names].some((name) => !["prompt", "instructions", "lyrics", "input_image", "input_images", "input_audio", "model"].includes(name))) sends.push("settings")
    return { operation, shape: op.shape, request: `${submit.method} ${host}${new URL(spec.baseUrl).pathname.replace(/\/$/, "")}${submit.path}`, sends, async: Boolean(op.recipe.poll) }
  })
  const models: StudioCustomModelSummary[] = [
    ...spec.models.map((model): StudioCustomModelSummary => ({ id: model.id, label: model.label ?? model.id, operation: model.operation, price: model.price ?? null, fromList: false })),
    ...spec.modelLists.map((list): StudioCustomModelSummary => ({ id: null, label: `(${list.path})`, operation: list.operation, price: list.defaults.price ?? null, fromList: true })),
  ]
  return {
    host, baseUrl: spec.baseUrl, kinds: customProviderKinds(spec), operations, models,
    modelLists: spec.modelLists.map((list) => ({ operation: list.operation, url: `${host}${new URL(spec.baseUrl).pathname.replace(/\/$/, "")}${list.path}` })),
    keySlot: spec.keySlot, authScheme: spec.auth.scheme, authName: spec.auth.scheme === "bearer" ? null : spec.auth.name,
    pricesDeclared: customDeclaresPrices(spec), rateLimitPerMinute: spec.rateLimitPerMinute,
  }
}

// ---- views the router returns ----

export type StudioCustomCreator =
  | { kind: "owner" }
  | { kind: "agent"; chatId: string; subChatId: string; label: string | null }

export interface StudioCustomPending {
  kind: "add" | "update"
  proposedAt: number
  /** Identifies exactly this proposal (time and a hash of the spec): the owner's answer must carry it, so a spec the owner did not see cannot be approved. */
  version: string
  /** For an update: what changes (material ones are why the owner is asked). */
  changes: StudioCustomChange[]
  summary: StudioCustomApprovalSummary
  createdBy: StudioCustomCreator
}

export interface StudioCustomLastTest {
  at: number
  ok: boolean
  /** "key" when only the key was checked; otherwise the operation that was run. */
  operation: StudioCustomOperation | "key"
  model: string | null
  error: StudioError | null
  /** Sync output only: what came back (sniffed, nothing is stored). */
  output: { mime: string | null; bytes: number | null; host: string | null } | null
  modelCount: number | null
}

export interface StudioCustomProviderView {
  /** The spec id; the provider id Студия uses is `providerId`. */
  id: string
  providerId: `custom:${string}`
  label: string
  host: string
  homepage: string | null
  keyUrl: string | null
  keyHint: string
  kinds: StudioKind[]
  operations: StudioCustomOperation[]
  createdBy: StudioCustomCreator
  createdAt: number
  approvedAt: number | null
  enabled: boolean
  state: StudioCustomProviderState
  keySlot: string
  keySet: boolean
  keyTail: string | null
  /** Any model declares a price. */
  pricesDeclared: boolean
  /** The owner confirmed the prices now in force. False: every paid call by an agent asks the owner. */
  pricesConfirmed: boolean
  priceConfirmedAt: number | null
  specVersion: number
  /** An approval is waiting: a first add (state "awaiting-approval") or an update of a provider that is already in use. */
  pending: StudioCustomPending | null
  lastError: StudioError | null
  lastTest: StudioCustomLastTest | null
  modelCount: number
}

export interface StudioCustomProviderDetail extends StudioCustomProviderView {
  /** The spec in force (null until the first approval). */
  spec: StudioCustomProviderSpec | null
  /** The spec awaiting approval. */
  proposed: StudioCustomProviderSpec | null
  summary: StudioCustomApprovalSummary | null
}

export type StudioCustomValidation = { ok: true; summary: StudioCustomApprovalSummary; spec: StudioCustomProviderSpec } | { ok: false; issues: StudioCustomIssue[] }

/** Result of an agent's proposal (`propose`): a card is needed, or the change was minor and applied. */
export type StudioCustomProposal =
  | { ok: true; id: string; providerId: `custom:${string}`; outcome: "awaiting-approval"; kind: "add" | "update"; changes: StudioCustomChange[]; summary: StudioCustomApprovalSummary }
  | { ok: true; id: string; providerId: `custom:${string}`; outcome: "applied"; changes: StudioCustomChange[]; summary: StudioCustomApprovalSummary }
  | { ok: false; issues: StudioCustomIssue[] }

export type StudioCustomEvent =
  | { type: "approved" | "declined"; id: string; kind: "add" | "update"; createdBy: StudioCustomCreator }
  | { type: "removed"; id: string; createdBy: StudioCustomCreator }

export interface StudioCustomTestResult {
  ok: boolean
  operation: StudioCustomOperation | "key"
  model: string | null
  error: StudioError | null
  modelCount: number | null
  output: StudioCustomLastTest["output"]
}

// ---- inputs of the router ----

const idInput = z.string().regex(STUDIO_CUSTOM_ID_RE)
export const studioCustomIdInput = z.object({ id: idInput }).strict()
/** The owner's answer to a proposal: the id and the version of the proposal as the card showed it. */
export const studioCustomAnswerInput = z.object({ id: idInput, version: z.string().min(1).max(64) }).strict()
export const studioCustomSpecInput = z.object({ spec: z.unknown() }).strict()
export const studioCustomAddInput = z.object({ spec: z.unknown(), confirmPrices: z.boolean().optional() }).strict()
export const studioCustomUpdateInput = z.object({ id: idInput, spec: z.unknown(), confirmPrices: z.boolean().optional() }).strict()
export const studioCustomKeyInput = z.object({ id: idInput, key: z.string().trim().min(STUDIO_CUSTOM_LIMITS.keyMin).max(STUDIO_CUSTOM_LIMITS.keyMax).refine((value) => !/[\s\u0000-\u001f\u007f]/.test(value), "A key has no spaces or line breaks") }).strict()
export const studioCustomEnabledInput = z.object({ id: idInput, enabled: z.boolean() }).strict()
export const studioCustomTestInput = z.object({
  id: idInput,
  /** Absent: only the key is checked (a free call). With an operation and a model, one minimal real request is sent (it may cost money). */
  operation: studioCustomOperationSchema.optional(),
  model: z.string().min(1).max(200).optional(),
}).strict()

/**
 * The `studio` router's custom-provider procedures (all owner-only; an agent token reaches none of them — agents use their tools,
 * which call the same server code and only ever create approval requests):
 *   customProviders()                              → StudioCustomProviderView[]            query
 *   customProvider({ id })                         → StudioCustomProviderDetail | null     query (the approval card polls it)
 *   customProviderValidate({ spec })               → StudioCustomValidation                query (schema, templates, DNS; sends nothing to the provider)
 *   customProviderAdd({ spec, confirmPrices? })    → StudioCustomProviderDetail            mutation: the owner adds one by hand; in force at once
 *   customProviderUpdate({ id, spec, confirmPrices? }) → StudioCustomProviderDetail        mutation: the owner edits the spec; in force at once (a changed host clears the key)
 *   customProviderApprove({ id, version })         → StudioCustomProviderDetail            mutation: «Разрешить» (first add or a material update)
 *   customProviderDecline({ id, version })         → { ok: true }                          mutation: «Отклонить» (a first add is discarded; an update proposal is dropped)
 *   customProviderRemove({ id })                   → { ok: true }                          mutation
 *   customProviderSetKey({ id, key })              → StudioCustomProviderView              mutation: saved (tested when the provider is approved)
 *   customProviderClearKey({ id })                 → StudioCustomProviderView              mutation
 *   customProviderConfirmPrices({ id })            → StudioCustomProviderView              mutation: «подтвердить цены»
 *   customProviderSetEnabled({ id, enabled })      → StudioCustomProviderView              mutation
 *   customProviderTest({ id, operation?, model? }) → StudioCustomTestResult                mutation
 */
export const STUDIO_CUSTOM_PROVIDER_PROCEDURES = [
  "customProviders", "customProvider", "customProviderValidate", "customProviderAdd", "customProviderUpdate", "customProviderApprove", "customProviderDecline",
  "customProviderRemove", "customProviderSetKey", "customProviderClearKey", "customProviderConfirmPrices", "customProviderSetEnabled", "customProviderTest",
] as const

/** A preset (name, kinds, where to get a key) for a custom provider, so code that reads presets treats it like a built-in cloud one. */
export function customProviderPreset(view: Pick<StudioCustomProviderView, "providerId" | "label" | "kinds" | "keyUrl" | "keyHint">): StudioProviderPreset {
  return {
    id: view.providerId, name: view.label, label: view.label, kinds: view.kinds, family: "cloud", needsKey: true, target: null,
    keyHint: view.keyHint, keyUrl: view.keyUrl ?? "",
  }
}

