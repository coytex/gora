import { z } from "zod"

export const STRUCTURE_NODE_KINDS = ["endpoint", "table", "service", "queue"] as const
export type StructureNodeKind = (typeof STRUCTURE_NODE_KINDS)[number]
export const STRUCTURE_KINDS = [...STRUCTURE_NODE_KINDS, "link"] as const
export type StructureKind = (typeof STRUCTURE_KINDS)[number]

/** Черновик | Работает | В работе | Расходится | Найдено в коде */
export const STRUCTURE_STATUSES = ["draft", "live", "in_work", "diverged", "found"] as const
export type StructureStatus = (typeof STRUCTURE_STATUSES)[number]

export const LINK_RELATIONS = ["reads", "writes", "calls", "publishes", "consumes", "references"] as const
export type LinkRelation = (typeof LINK_RELATIONS)[number]
export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const
export type HttpMethod = (typeof HTTP_METHODS)[number]
export const INPUT_PLACES = ["body", "query", "params", "header"] as const

export const STRUCTURE_LIMITS = {
  nodes: 2000, links: 6000, items: 4000, evidence: 5, summary: 240, name: 160, path: 300,
  fields: 120, columns: 200, inputs: 8, outputs: 12, middleware: 20,
  claimTtlMs: 6 * 3_600_000, staleMs: 15 * 60_000, overlayMaxAgeMs: 24 * 3_600_000, overlays: 6, branchSnapshots: 8,
  snapshotBytes: 1_500_000,
  /** The stored plan (one JSON value): a plan of the full node cap stays well under it; past it an update is refused with a clear reason. */
  planBytes: 3_000_000,
} as const

const str = (max: number) => z.string().trim().min(1).max(max)
const text = (max: number) => z.string().trim().max(max)

export const evidenceSchema = z.object({ file: str(500), line: z.number().int().min(1).max(10_000_000), symbol: text(200).optional() }).strict()
export type Evidence = z.infer<typeof evidenceSchema>

export const fieldSchema = z.object({
  name: str(120),
  /** Free text; the extractor uses: string number boolean uuid timestamp date json enum array object unknown (or the raw db type, e.g. "varchar"). */
  type: str(80),
  optional: z.boolean().optional(), nullable: z.boolean().optional(),
  enum: z.array(str(80)).max(50).optional(),
  /** Column references: "table.column". */
  ref: text(200).optional(),
  primaryKey: z.boolean().optional(), unique: z.boolean().optional(),
  note: text(200).optional(),
}).strict()
export type Field = z.infer<typeof fieldSchema>

export const inputSchema = z.object({
  in: z.enum(INPUT_PLACES), schemaRef: text(200).optional(),
  fields: z.array(fieldSchema).max(STRUCTURE_LIMITS.fields).optional(),
  /** The schema was only partly resolved (.pick/.omit/spread/unknown call): the field list may be incomplete. */
  inexact: z.boolean().optional(),
}).strict()
export const outputSchema = z.object({
  status: z.number().int().min(100).max(599), schemaRef: text(200).optional(),
  fields: z.array(fieldSchema).max(STRUCTURE_LIMITS.fields).optional(),
}).strict()
export const indexSchema = z.object({ name: text(160).optional(), columns: z.array(str(120)).max(20), unique: z.boolean().optional() }).strict()
export const relationSchema = z.object({ to: str(160), kind: z.enum(["one", "many", "fk"]), via: text(160).optional() }).strict()

/** One flat bag; `kind` decides which parts are used. */
export const detailsSchema = z.object({
  method: z.enum(HTTP_METHODS).optional(), path: text(STRUCTURE_LIMITS.path).optional(),
  /** Names of middleware applied to the route, in order (callee identifier text); no meaning is attached to them. */
  middleware: z.array(str(80)).max(STRUCTURE_LIMITS.middleware).optional(),
  inputs: z.array(inputSchema).max(STRUCTURE_LIMITS.inputs).optional(),
  outputs: z.array(outputSchema).max(STRUCTURE_LIMITS.outputs).optional(),
  columns: z.array(fieldSchema).max(STRUCTURE_LIMITS.columns).optional(),
  indexes: z.array(indexSchema).max(60).optional(),
  relations: z.array(relationSchema).max(60).optional(),
  serviceKind: z.enum(["http", "sdk", "other"]).optional(), host: text(200).optional(),
  /** Queue items: a work queue, a topic (kafka-like) or an in-process event. */
  queueKind: z.enum(["queue", "topic", "event"]).optional(),
  /** Links only (node keys). */
  from: text(300).optional(), to: text(300).optional(), relation: z.enum(LINK_RELATIONS).optional(),
  /** 0..1, AI-inferred links and items. */
  confidence: z.number().min(0).max(1).optional(),
}).strict()
export type StructureDetails = z.infer<typeof detailsSchema>

// ---- agent / tRPC inputs (keys are computed server-side) ----
export const planNodeInputSchema = z.object({
  kind: z.enum(STRUCTURE_NODE_KINDS), name: str(STRUCTURE_LIMITS.name),
  method: z.enum(HTTP_METHODS).optional(), path: text(STRUCTURE_LIMITS.path).optional(),
  summary: text(STRUCTURE_LIMITS.summary).optional(),
  /** Group label; default is computed (assignResources). */
  resource: text(80).optional(),
  details: detailsSchema.optional(),
  /** Explicit binding to a code item key when automatic matching cannot work (renamed path, plural/singular table). */
  boundTo: text(300).optional(),
  /** The project's own service (unit key, see `unitSchema`) the node belongs to; absent in a one-backend project. */
  unit: text(80).optional(),
}).strict().superRefine((n, ctx) => {
  if (n.kind === "endpoint" && (!n.method || !n.path)) ctx.addIssue({ code: "custom", message: "endpoint needs method and path" })
})
export type PlanNodeInput = z.infer<typeof planNodeInputSchema>
export const planLinkInputSchema = z.object({
  /** A canonical key, "METHOD /path", "table:name", or a bare name that is unique among nodes. */
  from: str(300), to: str(300), relation: z.enum(LINK_RELATIONS), summary: text(STRUCTURE_LIMITS.summary).optional(),
}).strict()
export type PlanLinkInput = z.infer<typeof planLinkInputSchema>

export const reportItemInputSchema = z.object({
  kind: z.enum(STRUCTURE_NODE_KINDS), name: str(STRUCTURE_LIMITS.name),
  method: z.enum(HTTP_METHODS).optional(), path: text(STRUCTURE_LIMITS.path).optional(),
  summary: text(STRUCTURE_LIMITS.summary).optional(), details: detailsSchema.optional(),
  /** At least one; each is verified on disk (file inside the root, line within the file). */
  evidence: z.array(evidenceSchema).min(1).max(STRUCTURE_LIMITS.evidence),
  confidence: z.number().min(0).max(1).optional(),
  /** The project's own service (unit key) the item lives in; absent in a one-backend project. */
  unit: text(80).optional(),
}).strict()
export const reportLinkInputSchema = z.object({
  from: str(300), to: str(300), relation: z.enum(LINK_RELATIONS),
  evidence: z.array(evidenceSchema).min(1).max(STRUCTURE_LIMITS.evidence), confidence: z.number().min(0).max(1).optional(),
}).strict()

// ---- stored shapes (kv) ----
export const storedPlanNodeSchema = z.object({
  key: str(300), kind: z.enum(STRUCTURE_NODE_KINDS), name: str(STRUCTURE_LIMITS.name),
  method: z.enum(HTTP_METHODS).optional(), path: text(STRUCTURE_LIMITS.path).optional(),
  summary: text(STRUCTURE_LIMITS.summary), resource: text(80).optional(), details: detailsSchema.optional(),
  boundTo: text(300).optional(), rev: z.number().int(), createdAt: z.number(), updatedAt: z.number(),
  /** Unit key of the node (its key is scoped by it); absent in a one-backend project. */
  unit: text(80).optional(),
}).strict()
export const storedPlanLinkSchema = z.object({
  key: str(700), from: str(300), to: str(300), relation: z.enum(LINK_RELATIONS),
  summary: text(STRUCTURE_LIMITS.summary), rev: z.number().int(), createdAt: z.number(),
}).strict()
export const structurePlanSchema = z.object({
  v: z.literal(1), rev: z.number().int(), approvedRev: z.number().int().nullable(), approvedAt: z.number().nullable(),
  nodes: z.array(storedPlanNodeSchema).max(STRUCTURE_LIMITS.nodes), links: z.array(storedPlanLinkSchema).max(STRUCTURE_LIMITS.links),
  updatedAt: z.number(),
  /** Services the draft declared (source "plan"); absent in a one-backend project. */
  units: z.array(z.lazy(() => unitSchema)).max(40).optional(),
}).strict()
export type StructurePlan = z.infer<typeof structurePlanSchema>
export type StoredPlanNode = z.infer<typeof storedPlanNodeSchema>
export type StoredPlanLink = z.infer<typeof storedPlanLinkSchema>

export const codeItemSchema = z.object({
  key: str(700), kind: z.enum(STRUCTURE_KINDS), name: str(STRUCTURE_LIMITS.name),
  method: z.enum(HTTP_METHODS).optional(), path: text(STRUCTURE_LIMITS.path).optional(),
  summary: text(STRUCTURE_LIMITS.summary).optional(),
  evidence: z.array(evidenceSchema).min(1).max(STRUCTURE_LIMITS.evidence),
  /** exact = static analysis; likely = reported by an agent («вероятно»). */
  confidence: z.enum(["exact", "likely"]), origin: z.enum(["extractor", "agent"]),
  details: detailsSchema.optional(),
  /** Unit key the item belongs to (set in multi-unit projects; endpoint and table keys are scoped by it). */
  unit: text(80).optional(),
}).strict()
export type CodeItem = z.infer<typeof codeItemSchema>
export const codeSnapshotSchema = z.object({
  v: z.literal(1), source: str(120), root: str(1000), extractedAt: z.number(), durationMs: z.number(),
  filesScanned: z.number().int(), stacks: z.array(str(40)).max(10), truncated: z.boolean(), warnings: z.array(text(300)).max(50),
  items: z.array(codeItemSchema).max(STRUCTURE_LIMITS.items),
  /** The project's own services found in this extraction; absent (or empty) for a one-backend project. */
  units: z.array(z.lazy(() => unitSchema)).max(40).optional(),
  /** Folders that only copy one of the units (listed in the picker, never read). */
  copies: z.array(z.lazy(() => unitCopySchema)).max(60).optional(),
  /** Frameworks the manifests name (recognised by the extractor or not): tells "no code" from "code we cannot read". */
  seen: z.array(str(40)).max(40).optional(),
}).strict()
export type CodeSnapshot = z.infer<typeof codeSnapshotSchema>
export const reportedStateSchema = z.object({ v: z.literal(1), items: z.array(codeItemSchema).max(STRUCTURE_LIMITS.items), updatedAt: z.number() }).strict()
export type ReportedState = z.infer<typeof reportedStateSchema>
export const claimsStateSchema = z.object({
  v: z.literal(1), claims: z.array(z.object({ key: str(700), chatId: str(200), at: z.number(), note: text(200).optional() }).strict()).max(500),
}).strict()
export type ClaimsState = z.infer<typeof claimsStateSchema>

// ---- the merged view (wire type of structure.get) ----
export interface DiffEntry { field: string; kind: "missing_in_code" | "type_mismatch" | "extra_in_code"; plan?: string; code?: string }
export interface StructureItemView {
  /** idOfKey(key), stable, safe for DOM ids and React keys. */
  id: string
  key: string
  kind: StructureKind
  status: StructureStatus
  name: string
  method?: HttpMethod
  /** Display path, with the original parameter names (code's path wins over the plan's). */
  path?: string
  summary: string
  /** Group key + label source; see assignResources. null = "other". */
  resource: string | null
  /** The resource is a group an agent made (`set_groups`), not a path segment: its name is the label as written. */
  groupAi?: true
  planned: boolean
  inCode: boolean
  /** Code evidence came only from agent reports: show «вероятно». */
  likely: boolean
  /** null when not planned; "approved" when plan rev <= approvedRev; else "proposed". */
  planState: "approved" | "proposed" | null
  evidence: Evidence[]
  /** Non-empty only for status "diverged" (plus informational extra_in_code entries on any matched card). */
  diff: DiffEntry[]
  /** Merged: code details win; plan details fill gaps. */
  details: StructureDetails
  /** Link items only; true when an endpoint key of the link has no item in this view. */
  dangling?: boolean
  /** Phase-2 hook (editing implemented cards becomes an agent task). Always false in phase 1. */
  editable: false
  /** Endpoints only: a short summary of the extracted flow (see `structure.flow`). */
  flow?: { steps: number; exits: number; described: number }
  /** The project's own service the item lives in (a `UnitView.key`); null/absent in a one-backend project or when unknown. */
  unit?: string | null
}
export interface StructureView {
  enabled: boolean
  plan: { exists: boolean; rev: number; approvedRev: number | null; approvedAt: number | null; pendingCount: number }
  code: { hasSnapshot: boolean; extractedAt: number | null; stale: boolean; stacks: string[]; exact: boolean; truncated: boolean; warnings: string[] }
  counts: Record<StructureStatus, number>
  resources: { key: string; label: string; count: number }[]
  /** Present while an agent's groups are in force (`set_groups`); absent while the URL grouping shows. */
  aiGroups?: AiGroupsInfo
  items: StructureItemView[]
  /** Small summary of the logic layer (flows, apps, processes); the heavy data comes from separate queries. */
  logic?: { hasLogic: boolean; flows: number; apps: number; processes: number; autoProcesses: boolean }
  /**
   * The project's own services (several backends, microservices), in a stable order. Absent, empty or one entry: the
   * project is one backend and the UI shows no service level.
   */
  units?: UnitView[]
  /** Folders that only copy one of `units` (never read, never counted); the picker shows them in a collapsed group. */
  copies?: UnitCopy[]
}

// ---- keys and matching (pure) ----
/** "/api/v1/orders/:id{[0-9]+}/" , "/orders/{id}" , "/orders/<int:id>" , "/orders/[id]" -> "/api/v1/orders/{id}" (names kept). */
export function normalizePath(path: string): string {
  const raw = ("/" + (path.trim().split(/[?#]/)[0] ?? "")).replace(/\/+/g, "/")
  const segs = raw.split("/").filter(Boolean).map((seg) => {
    const m = /^:([^/{}]+?)\??(?:\{.*\})?$/.exec(seg) ?? /^\{([^}]+)\}$/.exec(seg) ?? /^<(?:[a-z]+:)?([^>]+)>$/i.exec(seg) ?? /^\[([^\]]+)\]$/.exec(seg)
    return m ? `{${m[1]}}` : seg
  })
  return "/" + segs.join("/")
}
/** normalizePath with parameter names erased and static segments lowercased: the matching shape. */
export function pathShape(path: string): string {
  return normalizePath(path).split("/").map((s) => (/^\{.*\}$/.test(s) ? "{}" : s.toLowerCase())).join("/")
}
export const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
/**
 * Keys of a multi-unit project scope endpoints and tables by the unit: "endpoint:api/GET /health", "table:billing/users".
 * Queues, outside services and links stay project-wide; a unit itself is "unit:<key>". A one-unit project keeps the plain
 * keys ("endpoint:GET /health"). A unit key is a slug, so the "/" after it is unambiguous.
 */
export const unitNodeKey = (unit: string) => `unit:${unit}`
export function parseKey(key: string): { kind: string; unit: string | null; rest: string } {
  const m = /^(endpoint|table):(?:([a-z0-9][a-z0-9-]*)\/)?([\s\S]*)$/.exec(key)
  if (m) return { kind: m[1]!, unit: m[2] ?? null, rest: m[3]! }
  const u = /^unit:([a-z0-9][a-z0-9-]*)$/.exec(key)
  if (u) return { kind: "unit", unit: u[1]!, rest: "" }
  const i = key.indexOf(":")
  return { kind: i < 0 ? key : key.slice(0, i), unit: null, rest: i < 0 ? "" : key.slice(i + 1) }
}
/** The unit an endpoint, table or unit key is scoped to; null for plain keys, queues, services and links. */
export const unitOfKey = (key: string): string | null => parseKey(key).unit
/** Scope an endpoint or table key by a unit (idempotent); other keys are returned as they are. */
export function scopeKey(key: string, unit: string | null | undefined): string {
  if (!unit) return key
  const p = parseKey(key)
  return (p.kind === "endpoint" || p.kind === "table") && p.unit === null ? `${p.kind}:${unit}/${p.rest}` : key
}
/** The plain (unscoped) form of a key. */
export function baseKey(key: string): string {
  const p = parseKey(key)
  return (p.kind === "endpoint" || p.kind === "table") && p.unit !== null ? `${p.kind}:${p.rest}` : key
}
export const endpointKey = (method: string, path: string, unit?: string | null) => scopeKey(`endpoint:${method.toUpperCase()} ${pathShape(path)}`, unit)
export const tableKey = (name: string, unit?: string | null) => scopeKey(`table:${(name.split(".").pop() ?? name).toLowerCase().replace(/[^a-z0-9]/g, "")}`, unit)
export const serviceKey = (nameOrHost: string) => `service:${slug(nameOrHost)}`
export const queueKey = (name: string) => `queue:${slug(name)}`
export const linkKey = (fromKey: string, relation: LinkRelation, toKey: string) => `link:${fromKey}>${relation}>${toKey}`
export function keyOfNode(n: { kind: StructureNodeKind; name: string; method?: string; path?: string; unit?: string | null }): string {
  const unit = n.unit ? slug(n.unit) || null : null
  if (n.kind === "endpoint") return endpointKey(n.method ?? "GET", n.path ?? "/", unit)
  if (n.kind === "table") return tableKey(n.name, unit)
  if (n.kind === "service") return serviceKey(n.name)
  return queueKey(n.name)
}
/** True when both are endpoint keys of the same method and the code shape ends with the plan shape on a segment boundary (a deployment prefix such as /api/v1 differs). */
export function endpointSuffixMatch(planKey: string, codeKey: string): boolean {
  const re = /^endpoint:(?:([a-z0-9][a-z0-9-]*)\/)?([A-Z]+) (\/.*)$/
  const p = re.exec(planKey), c = re.exec(codeKey)
  if (!p || !c || p[2] !== c[2] || p[3] === "/") return false
  // two different units never match; a plain key (no unit) matches any
  if (p[1] && c[1] && p[1] !== c[1]) return false
  return c[3] === p[3] || c[3]!.endsWith(p[3]!)
}
/**
 * Resolve an agent-written reference to a node key among `nodes`; null when unknown or ambiguous.
 * Also understood: "<unit>/<ref>" (the reference inside one unit) and "unit:<key>" (when `knownUnits` lists it).
 */
export function resolveRef(ref: string, nodes: readonly { key: string; kind: StructureKind; name: string; method?: string; path?: string }[], knownUnits?: readonly string[]): string | null {
  const r = ref.trim()
  if (nodes.some((n) => n.key === r)) return r
  const um = /^unit:([a-z0-9][a-z0-9-]*)$/.exec(r)
  if (um) return knownUnits?.includes(um[1]!) ? r : null
  const sm = /^([a-z0-9][a-z0-9-]*)\/(.+)$/.exec(r)
  if (sm) {
    const inUnit = nodes.filter((n) => unitOfKey(n.key) === sm[1])
    if (inUnit.length > 0) return resolveRef(sm[2]!, inUnit)
  }
  const m = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)$/i.exec(r)
  if (m) {
    const k = endpointKey(m[1]!, m[2]!)
    if (nodes.some((n) => n.key === k)) return k
    const hits = nodes.filter((n) => n.kind === "endpoint" && baseKey(n.key) === k)
    return hits.length === 1 ? hits[0]!.key : null
  }
  const named = nodes.filter((n) => n.kind !== "endpoint" && n.kind !== "link" && (n.name.toLowerCase() === r.toLowerCase() || tableKey(n.name) === tableKey(r) && n.kind === "table"))
  return named.length === 1 ? named[0]!.key : null
}
/** 16 hex chars, FNV-1a x2; no node crypto so the renderer can use it. */
export function idOfKey(key: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x9e3779b9
  for (let i = 0; i < key.length; i++) { a = Math.imul(a ^ key.charCodeAt(i), 0x01000193) >>> 0; b = Math.imul(b ^ key.charCodeAt(i), 0x85ebca6b) >>> 0 }
  return `s${a.toString(16).padStart(8, "0")}${b.toString(16).padStart(8, "0")}`
}

// ======================================================================================================
// Stage 2: business logic and links (flows, processes, map). See docs/structure-logic-contract.md.
// ======================================================================================================

// ---- owner-facing status ----
export type OwnerStatus = "ok" | "planned" | "attention"
export const ownerStatus = (s: StructureStatus): OwnerStatus =>
  s === "live" ? "ok" : s === "draft" || s === "in_work" ? "planned" : "attention"

export const LOGIC_LIMITS = {
  stepsPerFlow: 150, callDepth: 4, branchDepth: 4, fnBudget: 500, flowsBytes: 2_500_000,
  processes: 60, processEndpoints: 40, noteChars: 200, notes: 2000, extraSteps: 200,
  apps: 12, clientCalls: 800, mapEdges: 4000, mapNodes: 1500, label: 160, cond: 160,
} as const

/** exact = static analysis; inexact = static but partial (dynamic dispatch, unresolved arg); ai = described by an agent */
export const FLOW_CONFIDENCE = ["exact", "inexact", "ai"] as const
export type FlowConfidence = (typeof FLOW_CONFIDENCE)[number]
export const DB_OPS = ["select", "query", "insert", "update", "delete", "upsert", "raw"] as const
export type DbOp = (typeof DB_OPS)[number]
export const FLOW_STEP_KINDS = ["input", "middleware", "db", "call", "external", "publish", "consume", "branch", "tx", "respond", "throw", "note"] as const
export type FlowStepKind = (typeof FLOW_STEP_KINDS)[number]

const stepBase = {
  /** D3: stable id. */
  id: str(40),
  /** Short machine label: "INSERT orders", "submitOrder()", "POST api.payments.example". Plain text comes from notes. */
  label: str(LOGIC_LIMITS.label),
  evidence: z.array(evidenceSchema).min(1).max(2),
  confidence: z.enum(FLOW_CONFIDENCE),
  /** Inside a for/while/map callback. */
  inLoop: z.boolean().optional(),
}
export const flowExitSchema = z.object({
  /** Resolved HTTP status; null when only an error code is known. */
  status: z.number().int().min(100).max(599).nullable(),
  errorKind: z.enum(["response", "HTTPException", "custom", "unknown"]),
  code: text(80).optional(), message: text(160).optional(),
}).strict()
export type FlowExit = z.infer<typeof flowExitSchema>

type FlowStepCommon = { id: string; label: string; evidence: Evidence[]; confidence: FlowConfidence; inLoop?: boolean }
export type FlowStep =
  | (FlowStepCommon & { kind: "input"; place: "body" | "query" | "params" | "header"; schemaRef?: string; fieldCount?: number })
  | (FlowStepCommon & { kind: "middleware"; name: string; args?: string[]; role: "authn" | "authz" | "other"; exits?: FlowExit[] })
  | (FlowStepCommon & { kind: "db"; op: DbOp; tables: string[]; columns?: string[]; where?: string[]; joins?: string[]; raw?: boolean })
  | (FlowStepCommon & { kind: "call"; fn: string; file: string; line: number; steps: FlowStep[]; recursive?: boolean; truncated?: boolean })
  | (FlowStepCommon & { kind: "external"; service: string; client: "fetch" | "axios" | "sdk" | "other"; httpMethod?: string; urlTemplate?: string; hostKnown: boolean })
  | (FlowStepCommon & { kind: "publish" | "consume"; queue: string })
  | (FlowStepCommon & { kind: "branch"; cond: string; then: FlowStep[]; else?: FlowStep[]; exit?: FlowExit })
  | (FlowStepCommon & { kind: "tx"; steps: FlowStep[] })
  | (FlowStepCommon & { kind: "respond"; statuses: number[]; schemaRef?: string })
  | (FlowStepCommon & { kind: "throw"; exit: FlowExit })
  | (FlowStepCommon & { kind: "note"; text: string })

const lit = <K extends string>(k: K) => z.literal(k)
export const flowStepSchema: z.ZodType<FlowStep> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z.object({ ...stepBase, kind: lit("input"), place: z.enum(["body", "query", "params", "header"]), schemaRef: text(200).optional(), fieldCount: z.number().int().optional() }).strict(),
    z.object({
      ...stepBase, kind: lit("middleware"), name: str(120), args: z.array(text(80)).max(10).optional(),
      role: z.enum(["authn", "authz", "other"]), exits: z.array(flowExitSchema).max(10).optional(),
    }).strict(),
    z.object({
      ...stepBase, kind: lit("db"), op: z.enum(DB_OPS), tables: z.array(str(120)).max(12),
      columns: z.array(str(80)).max(40).optional(), where: z.array(str(80)).max(6).optional(), joins: z.array(str(120)).max(12).optional(), raw: z.boolean().optional(),
    }).strict(),
    z.object({
      ...stepBase, kind: lit("call"), fn: str(160), file: str(500), line: z.number().int().min(1),
      steps: z.array(flowStepSchema).max(LOGIC_LIMITS.stepsPerFlow), recursive: z.boolean().optional(), truncated: z.boolean().optional(),
    }).strict(),
    z.object({
      ...stepBase, kind: lit("external"), service: str(300), client: z.enum(["fetch", "axios", "sdk", "other"]),
      httpMethod: text(12).optional(), urlTemplate: text(300).optional(), hostKnown: z.boolean(),
    }).strict(),
    z.object({ ...stepBase, kind: z.enum(["publish", "consume"]), queue: str(300) }).strict(),
    z.object({
      ...stepBase, kind: lit("branch"), cond: text(LOGIC_LIMITS.cond), then: z.array(flowStepSchema).max(LOGIC_LIMITS.stepsPerFlow),
      else: z.array(flowStepSchema).max(LOGIC_LIMITS.stepsPerFlow).optional(), exit: flowExitSchema.optional(),
    }).strict(),
    z.object({ ...stepBase, kind: lit("tx"), steps: z.array(flowStepSchema).max(LOGIC_LIMITS.stepsPerFlow) }).strict(),
    z.object({ ...stepBase, kind: lit("respond"), statuses: z.array(z.number().int().min(100).max(599)).max(8), schemaRef: text(200).optional() }).strict(),
    z.object({ ...stepBase, kind: lit("throw"), exit: flowExitSchema }).strict(),
    z.object({ ...stepBase, kind: lit("note"), text: text(LOGIC_LIMITS.noteChars) }).strict(),
  ]),
) as z.ZodType<FlowStep>

export const flowSchema = z.object({
  /** endpoint key, or "worker:<queueKey>" for a consumer. */
  key: str(300),
  entry: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("endpoint"), endpoint: str(300) }).strict(),
    z.object({ kind: z.literal("consumer"), queue: str(300) }).strict(),
  ]),
  steps: z.array(flowStepSchema).max(LOGIC_LIMITS.stepsPerFlow),
  /** Aggregated terminal outcomes in code order: every respond status and every error exit, incl. from callees. */
  outcomes: z.array(z.object({ status: z.number().int().nullable(), code: text(80).optional(), stepId: str(40), error: z.boolean() }).strict()).max(60),
  truncated: z.boolean(), inexact: z.boolean(),
}).strict()
export type Flow = z.infer<typeof flowSchema>

// apps / modules / aggregated graph
export const appNodeSchema = z.object({ key: str(300), name: str(120), dir: str(300), framework: text(40).optional() }).strict()
export type AppNode = z.infer<typeof appNodeSchema>
export const clientCallSchema = z.object({
  app: str(300), method: z.enum(HTTP_METHODS), pathShape: str(300),
  endpoint: str(300).nullable(),
  evidence: z.array(evidenceSchema).min(1).max(2),
}).strict()
export type ClientCall = z.infer<typeof clientCallSchema>
export const MAP_RELATIONS = ["requests", "calls", "reads", "writes", "publishes", "consumes"] as const
export type MapRelation = (typeof MAP_RELATIONS)[number]
export const MAP_RELATION_LABEL: Record<MapRelation, string> =
  // i18n-ignore: edge labels fixed by the contract (R6)
  { requests: "обращается", calls: "вызывает", reads: "читает", writes: "пишет", publishes: "публикует", consumes: "получает" }
export const mapNodeSchema = z.object({
  key: str(300),
  kind: z.enum(["app", "endpoint", "module", "table", "service", "queue"]),
  label: str(160), group: text(120).optional(), file: text(500).optional(),
}).strict()
export type MapNode = z.infer<typeof mapNodeSchema>
export const mapEdgeSchema = z.object({
  id: str(40), from: str(300), to: str(300), relation: z.enum(MAP_RELATIONS),
  count: z.number().int().min(1), evidence: z.array(evidenceSchema).max(3), confidence: z.enum(FLOW_CONFIDENCE),
}).strict()
export type MapEdge = z.infer<typeof mapEdgeSchema>

export const logicSnapshotSchema = z.object({
  v: z.literal(1), source: str(120), extractedAt: z.number(),
  flows: z.array(flowSchema).max(STRUCTURE_LIMITS.items),
  apps: z.array(appNodeSchema).max(LOGIC_LIMITS.apps),
  clientCalls: z.array(clientCallSchema).max(LOGIC_LIMITS.clientCalls),
  modules: z.array(mapNodeSchema).max(LOGIC_LIMITS.mapNodes),
  edges: z.array(mapEdgeSchema).max(LOGIC_LIMITS.mapEdges),
  truncated: z.boolean(), warnings: z.array(text(300)).max(50),
}).strict()
export type LogicSnapshot = z.infer<typeof logicSnapshotSchema>

// ---- agent-authored layer (kv, plan side) ----
export const stepNoteSchema = z.object({ text: str(LOGIC_LIMITS.noteChars), at: z.number() }).strict()
export const EXTRA_STEP_KINDS = ["input", "db", "call", "external", "publish", "consume", "respond", "throw", "note"] as const
const extraStepFields = {
  after: str(40).nullable(),
  kind: z.enum(EXTRA_STEP_KINDS),
  text: str(LOGIC_LIMITS.noteChars),
  /** Required unless planned: verified on disk like report_code_items. */
  evidence: z.array(evidenceSchema).max(2).optional(), planned: z.boolean().optional(),
}
const evidenceOrPlanned = (s: { planned?: boolean; evidence?: unknown[] }) => !!s.planned || (s.evidence?.length ?? 0) > 0
export const extraStepInputSchema = z.object(extraStepFields).strict().refine(evidenceOrPlanned, "evidence or planned:true")
export type ExtraStepInput = z.infer<typeof extraStepInputSchema>
export const extraStepSchema = z.object({ id: str(40), ...extraStepFields }).strict().refine(evidenceOrPlanned, "evidence or planned:true")
export type ExtraStep = z.infer<typeof extraStepSchema>
export const notesStateSchema = z.object({
  v: z.literal(1),
  flows: z.record(str(300), z.object({ notes: z.record(str(40), stepNoteSchema), extra: z.array(extraStepSchema).max(60) }).strict()),
  updatedAt: z.number(),
}).strict()
export type NotesState = z.infer<typeof notesStateSchema>

export const ACTOR_KINDS = ["client", "api", "db", "external", "queue", "worker"] as const
export const actorSchema = z.object({ id: str(80), kind: z.enum(ACTOR_KINDS), label: str(60), ref: text(300).optional() }).strict()
export type Actor = z.infer<typeof actorSchema>
export const processInputSchema = z.object({
  id: text(60).optional(), name: str(80), summary: text(240).optional(),
  endpoints: z.array(z.object({ ref: str(300), label: text(80).optional() }).strict()).min(1).max(LOGIC_LIMITS.processEndpoints),
}).strict()
export type ProcessInput = z.infer<typeof processInputSchema>
export const storedProcessSchema = z.object({
  id: str(60), name: str(80), summary: text(240), source: z.enum(["ai", "owner"]),
  endpoints: z.array(z.object({ ref: str(300), label: text(80).optional() }).strict()).max(LOGIC_LIMITS.processEndpoints),
  ownerName: text(80).optional(), hidden: z.boolean().optional(), rev: z.number().int(), updatedAt: z.number(),
}).strict()
export type StoredProcess = z.infer<typeof storedProcessSchema>
export const processesStateSchema = z.object({ v: z.literal(1), processes: z.array(storedProcessSchema).max(LOGIC_LIMITS.processes), updatedAt: z.number() }).strict()
export type ProcessesState = z.infer<typeof processesStateSchema>

// ---- wire types (not stored) ----
export type FlowStepView = FlowStep & {
  note?: { text: string; source: "ai" }
  planned?: boolean
  steps?: FlowStepView[]
  then?: FlowStepView[]
  else?: FlowStepView[]
}
export interface FlowView {
  key: string; endpointStatus: StructureStatus; ownerStatus: OwnerStatus
  /** Extra steps spliced, ai-confidence. */
  steps: FlowStepView[]
  outcomes: Flow["outcomes"]
  stats: { steps: number; exits: number; external: number; tablesRead: number; tablesWritten: number; described: number }
  hasCode: boolean; truncated: boolean; inexact: boolean; extractedAt: number | null; stale: boolean; orphanedNotes: number
}
export type SeqItem =
  | { t: "msg"; id: string; from: string; to: string; kind: FlowStepKind | "request" | "return"; label: string; note?: string; confidence: FlowConfidence; status: OwnerStatus; ref?: { flowKey: string; stepId: string }; dashed?: boolean }
  | { t: "frag"; id: string; kind: "alt" | "loop" | "tx"; cond: string; items: SeqItem[]; else?: SeqItem[] }
export interface ProcessView {
  id: string; name: string; summary: string
  /** auto: badge «авто»; ai/owner: «описано ИИ». */
  source: "ai" | "owner" | "auto"; described: boolean
  status: StructureStatus; ownerStatus: OwnerStatus; hidden: boolean
  stepCount: number; counts: Record<OwnerStatus, number>
  /** "6 шагов · всё работает" | "2 шага в планах" | "1 требует внимания" */
  headline: string
  actors: Actor[]; items: SeqItem[]
  endpoints: { key: string; label: string; status: StructureStatus; resolved: boolean }[]
}
export interface MapModelWire { nodes: MapNode[]; edges: MapEdge[]; apps: AppNode[]; unmatchedClientCalls: number; truncated: boolean }


// ---- the project's own services: several backends, microservices («Сервисы проекта») ----
// A unit is one of OUR backends (a workspace package, a docker-compose service, a Procfile process, a folder with its own
// manifest). Not to be confused with a node of kind "service", which is an OUTSIDE dependency (Stripe, an HTTP host).
export const UNIT_RUNTIMES = ["node", "python", "go", "rust", "java", "ruby", "php", "other"] as const
export type UnitRuntime = (typeof UNIT_RUNTIMES)[number]
/** How the unit was found: the project root itself, a workspace, compose, a Procfile, a nested manifest, or the plan. */
export const UNIT_SOURCES = ["root", "workspace", "compose", "procfile", "manifest", "plan"] as const
export type UnitSource = (typeof UNIT_SOURCES)[number]
export const unitSchema = z.object({
  /** Slug, unique in the project ("api", "billing"). */
  key: str(80),
  name: str(120),
  /** Folder relative to the project root; "" is the root. */
  dir: text(300),
  runtime: z.enum(UNIT_RUNTIMES),
  /** Frameworks seen in it (hono, drizzle, express, fastapi…), recognised by the extractor or not. */
  stacks: z.array(text(40)).max(12),
  /** The extractor read its endpoints and tables; false means only the plan or agent reports can describe it. */
  recognised: z.boolean(),
  /** Some routes sit behind one catch-all handler whose route list is built at run time and could not be read from the code. */
  dynamicRoutes: z.boolean().optional(),
  source: z.enum(UNIT_SOURCES),
  ports: z.array(z.number().int().min(1).max(65535)).max(8).optional(),
  /** Other units it starts after (compose depends_on). */
  dependsOn: z.array(str(80)).max(20).optional(),
}).strict()
export type Unit = z.infer<typeof unitSchema>
/**
 * A folder that only COPIES one of the units (the same package name, a near-identical tree: an audit snapshot, a backup, a
 * candidate build). It is not a service: never read, counted or given items; the picker lists it under «Копии» with its path.
 */
export const unitCopySchema = z.object({
  name: str(120),
  /** Folder relative to the project root. */
  dir: str(300),
  /** Key of the unit it copies. */
  of: str(80),
}).strict()
export type UnitCopy = z.infer<typeof unitCopySchema>
export interface UnitView extends Unit {
  counts: { endpoints: number; tables: number; queues: number; external: number }
  /** Links from this unit to another one: HTTP calls, a queue between them, a shared database («likely»). */
  links: { to: string; relation: LinkRelation; count: number; likely: boolean }[]
}

/**
 * The input a draft uses to declare a service it plans (`units` of propose_plan): the server fills what is missing
 * (runtime "other", no stacks, recognised false) and stores it with source "plan".
 */
export const planUnitInputSchema = z.object({
  key: text(80).optional(),
  name: str(120),
  /** Folder relative to the project root; "" or absent when not known yet. */
  dir: text(300).optional(),
  runtime: z.enum(UNIT_RUNTIMES).optional(),
  stacks: z.array(text(40)).max(12).optional(),
  ports: z.array(z.number().int().min(1).max(65535)).max(8).optional(),
  dependsOn: z.array(str(80)).max(20).optional(),
}).strict()
export type PlanUnitInput = z.infer<typeof planUnitInputSchema>

/**
 * Visible labels for resource keys. A nested key (`api/admin`) shows its last segment; when two keys share the last
 * segment the label keeps the parent (`api / admin`). Keys themselves never change.
 */
export function resourceLabels(keys: Iterable<string>): Map<string, string> {
  const list = [...new Set(keys)]
  const last = (k: string) => k.split("/").pop() ?? k
  const seen = new Map<string, number>()
  for (const k of list) seen.set(last(k), (seen.get(last(k)) ?? 0) + 1)
  return new Map(list.map((k) => [k, k.includes("/") && (seen.get(last(k)) ?? 0) > 1 ? k.split("/").join(" / ") : last(k)]))
}

// ---- AI groups: the owner-facing grouping of endpoints and tables, made by an agent (`set_groups` of the structure tool) ----
export const GROUP_LIMITS = { groups: 40, members: 600, patterns: 20, name: 60, summary: 200, pattern: 200 } as const
/** What the agent sends: one logical group. Members are item keys or refs (resolved like any ref); patterns are globs. */
export const groupInputSchema = z.object({
  name: str(GROUP_LIMITS.name),
  summary: text(GROUP_LIMITS.summary).optional(),
  members: z.array(str(700)).max(GROUP_LIMITS.members).optional(),
  /** Globs over endpoint paths ("/api/p2p/*", optionally "POST /api/*"); without a leading "/" they match the names of tables, queues and services. */
  patterns: z.array(str(GROUP_LIMITS.pattern)).max(GROUP_LIMITS.patterns).optional(),
}).strict()
export type GroupInput = z.infer<typeof groupInputSchema>
export const storedGroupSchema = z.object({
  name: str(GROUP_LIMITS.name), summary: text(GROUP_LIMITS.summary), members: z.array(str(700)).max(GROUP_LIMITS.members), patterns: z.array(str(GROUP_LIMITS.pattern)).max(GROUP_LIMITS.patterns),
}).strict()
export type StoredGroup = z.infer<typeof storedGroupSchema>
export const groupSetSchema = z.object({ rev: z.number().int(), setAt: z.number(), groups: z.array(storedGroupSchema).max(GROUP_LIMITS.groups) }).strict()
export type GroupSet = z.infer<typeof groupSetSchema>
/** One set per unit; the key "" is the set of a project without units. */
export const groupsStateSchema = z.object({ v: z.literal(1), sets: z.record(z.string().max(80), groupSetSchema) }).strict()
export type GroupsState = z.infer<typeof groupsStateSchema>
/** What the view tells the tab about the AI groups. */
export interface AiGroupsInfo { groups: number; setAt: number; rev: number; units: string[] }

// ---- routes that serve files ----
const STATIC_FILE_EXT = /\.(?:ico|png|jpe?g|svg|webp|gif|txt|xml|json|webmanifest|js|css|map|woff2?|glb|gltf)$/i
const STATIC_FIRST_SEGMENT = /^(?:static|assets|img|images|fonts|favicon.*)$/i
/** A GET endpoint that serves a file (an asset, an icon, a manifest) rather than a piece of the product's logic. */
export function isStaticFileRoute(item: { method?: string; path?: string }): boolean {
  if ((item.method ?? "GET").toUpperCase() !== "GET" || !item.path) return false
  const segs = item.path.split("?")[0]!.split("/").filter(Boolean)
  if (segs.length === 0) return false
  return STATIC_FILE_EXT.test(segs[segs.length - 1]!) || STATIC_FIRST_SEGMENT.test(segs[0]!)
}

// ---- «Поручить агенту построить недостающее»: what the plan still lacks in code, grouped by part ----
export interface PlanBuildGroup {
  /** Stable id of the part (service + group), used for the task's idempotency key. */
  id: string
  /** The service the part belongs to, when the project has several. */
  unit: string | null
  /** The part's key; null for cards no part took. */
  part: string | null
  /** The part's name as the cards show it («Заказы»); null for cards no part took. */
  label: string | null
  count: number
  endpoints: number
  tables: number
  /** Queues and outside services. */
  other: number
  /** A few card names for the preview. */
  sample: string[]
}
export interface PlanBuildPreview {
  /** Plan cards that have no code yet and nobody is building (links not counted). */
  missing: number
  groups: PlanBuildGroup[]
  /** Cards in parts beyond the task cap: they stay in the plan for a later round. */
  deferred: number
  /** The branch the queued work would start from. */
  branch: { id: string; name: string | null; label: string | null } | null
  /** Approved plan revision the preview is for. */
  approvedRev: number | null
}
export interface PlanBuildResult {
  created: number
  /** Parts that already had a task from this plan revision (a repeated click creates nothing twice). */
  existing: number
  failed: number
  tasks: { groupId: string; part: string | null; taskId: string | null; created: boolean; error?: string }[]
}
