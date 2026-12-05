/**
 * The result of scanning the project's code against its design («Схема»): found routes, tokens, components, raw values,
 * call bindings and the drift list. Pure (zod only) so main, renderer and the scan task share one contract.
 * The scan is written by the code-scan task and only read elsewhere.
 */
import { z } from "zod"

export const DESIGN_SCAN_VERSION = 1

export const DESIGN_SCAN_LIMITS = {
  routes: 600, tokens: 800, components: 500, rawValues: 500, bindings: 1000, drift: 1500, stacks: 4,
  id: 64, name: 120, path: 300, text: 300, route: 200, key: 200, value: 120,
  /** Files listed under one route, variants and props listed under one component, notes in the coverage block. */
  routeFiles: 60, variants: 40, props: 60, reasons: 8,
} as const

const L = DESIGN_SCAN_LIMITS
const str = (max: number) => z.string().min(1).max(max)
const count = z.number().int().min(0).max(1_000_000)
const line = z.number().int().min(1).max(10_000_000)

export const SCAN_STACKS = ["next-app", "next-pages", "react-router", "tailwind4"] as const
export type ScanStack = (typeof SCAN_STACKS)[number]
export const ROUTE_KINDS = ["next-app", "next-pages", "react-router"] as const
export const CONFIDENCES = ["high", "medium", "low"] as const
export const TOKEN_KINDS = ["color", "font", "space", "radius", "other"] as const
export const DRIFT_STATUSES = [
  "missing-in-code", "extra-in-code", "token-diverged", "raw-value", "state-not-found", "unplanned-call", "binding-without-call", "request-gone",
] as const
export type DriftStatus = (typeof DRIFT_STATUSES)[number]

const where = z.object({ file: str(L.path), line: line.optional() }).strict()

export const scanRouteSchema = z.object({
  id: str(L.id), app: str(L.name), route: str(L.route), file: str(L.path),
  kind: z.enum(ROUTE_KINDS), confidence: z.enum(CONFIDENCES),
  screenKey: str(L.key).optional(), name: str(L.name).optional(),
  /** The files that belong to this screen alone: its component and what only it imports (shared components are left out). */
  files: z.array(str(L.path)).max(L.routeFiles).optional(),
}).strict()

export const scanTokenSchema = z.object({
  id: str(L.id), name: str(L.name),
  values: z.object({ light: str(L.value).optional(), dark: str(L.value).optional(), default: str(L.value).optional() }).strict(),
  source: where, kind: z.enum(TOKEN_KINDS).optional(),
}).strict()

export const scanComponentSchema = z.object({
  id: str(L.id), name: str(L.name), file: str(L.path), line: line.optional(), usedBy: count,
  /** Variant values read from a static `cva({ variants })` or a union-typed `variant` prop; absent when none is statically visible. */
  variants: z.array(str(L.name)).max(L.variants).optional(),
  /** Prop names of the component's props type, when it is statically visible. */
  props: z.array(str(L.name)).max(L.props).optional(),
}).strict()

export const scanRawValueSchema = z.object({ file: str(L.path), colors: count, sizes: count, spacing: count }).strict()

export const scanBindingSchema = z.object({
  id: str(L.id), screen: str(L.key), endpoint: str(L.key), file: str(L.path), line,
  matched: count, unmatched: count,
}).strict()

export const scanDriftSchema = z.object({
  id: str(L.id), status: z.enum(DRIFT_STATUSES), subject: str(L.key), message: str(L.text),
  where: where.optional(), probable: z.boolean().optional(),
}).strict().superRefine((item, ctx) => {
  if (item.status === "state-not-found" && item.probable !== true) {
    ctx.addIssue({ code: "custom", path: ["probable"], message: "state-not-found is a guess and must carry probable: true" })
  }
  if (item.status !== "state-not-found" && item.probable === true) {
    ctx.addIssue({ code: "custom", path: ["probable"], message: "only state-not-found may be probable" })
  }
})

/** What the scan looked at and what it left out, so a partial result is never read as a complete one. */
export const scanCoverageSchema = z.object({
  filesScanned: count, filesSkipped: count,
  /** True when a file, size or time budget cut the scan: the lists may be incomplete. */
  truncated: z.boolean(),
  /** Why it was cut or what could not be read (at most 8 short lines). */
  reasons: z.array(str(L.text)).max(L.reasons),
  /** Next.js route files that are counted but not turned into screens. */
  ignored: z.object({ parallel: count, intercepting: count, layouts: count, handlers: count }).strict(),
  /** Client calls found under screens and how many of them matched a request of the server structure. */
  calls: z.object({ total: count, matched: count, unmatched: count }).strict(),
  /** Lets a later check tell whether the files changed since this scan. */
  fingerprint: str(L.id).optional(),
  durationMs: count,
}).strict()
export type ScanCoverage = z.infer<typeof scanCoverageSchema>

export const designScanSchema = z.object({
  version: z.literal(DESIGN_SCAN_VERSION),
  scannedAt: z.number().int().min(0),
  branch: str(L.name).nullable(),
  stacks: z.array(z.enum(SCAN_STACKS)).max(L.stacks),
  routes: z.array(scanRouteSchema).max(L.routes),
  tokens: z.array(scanTokenSchema).max(L.tokens),
  components: z.array(scanComponentSchema).max(L.components),
  rawValues: z.array(scanRawValueSchema).max(L.rawValues),
  bindings: z.array(scanBindingSchema).max(L.bindings),
  drift: z.array(scanDriftSchema).max(L.drift),
  /** Absent in a scan stored before the code scan existed. */
  coverage: scanCoverageSchema.optional(),
}).strict()

export type DesignScan = z.infer<typeof designScanSchema>
export type ScanRoute = z.infer<typeof scanRouteSchema>
export type ScanToken = z.infer<typeof scanTokenSchema>
export type ScanComponent = z.infer<typeof scanComponentSchema>
export type ScanRawValue = z.infer<typeof scanRawValueSchema>
export type ScanBinding = z.infer<typeof scanBindingSchema>
export type ScanDrift = z.infer<typeof scanDriftSchema>

export function emptyDesignScan(now = 0): DesignScan {
  return { version: DESIGN_SCAN_VERSION, scannedAt: now, branch: null, stacks: [], routes: [], tokens: [], components: [], rawValues: [], bindings: [], drift: [] }
}

export function isEmptyScan(scan: DesignScan): boolean {
  return scan.scannedAt === 0 && scan.stacks.length + scan.routes.length + scan.tokens.length + scan.components.length
    + scan.rawValues.length + scan.bindings.length + scan.drift.length === 0
}

export function parseDesignScan(raw: unknown): DesignScan | null {
  const parsed = designScanSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export function driftCounts(scan: Pick<DesignScan, "drift">): Record<DriftStatus, number> {
  const counts = Object.fromEntries(DRIFT_STATUSES.map((s) => [s, 0])) as Record<DriftStatus, number>
  for (const item of scan.drift) counts[item.status] += 1
  return counts
}

// ---- stable ids ----
function djb2(text: string): string {
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0
  return h.toString(36)
}

const norm = (part: string | number | undefined) => String(part ?? "").trim().replace(/\\/g, "/").toLowerCase()

/** Same parts, same id on every re-scan. The separator keeps ("a","bc") apart from ("ab","c"). */
export function scanId(kind: string, ...parts: Array<string | number | undefined>): string {
  return `${kind}-${djb2(parts.map(norm).join("\u001f"))}`
}

export function driftId(status: DriftStatus, subject: string, at?: { file: string; line?: number }): string {
  return scanId(status, subject, at?.file, at?.line)
}
