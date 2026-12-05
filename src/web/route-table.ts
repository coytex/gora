/**
 * The route classification table of the web build, generated from the real routers (never typed by hand):
 * route manifest (src/shared/route-manifest.ts, `.meta({ runsOn })` of every procedure) + device-role map
 * (area and read/write per procedure) + the web decisions of ./route-decisions.ts.
 *
 * `findUnclassified` is the build gate: a desktop-local / split-without-half / runtimeTarget procedure with no web
 * decision, a decision for a path that does not exist, or an alias to a server path the server does not publish.
 */
import { isPublishedOnServer, type RouteClass, type RouteManifest } from "../shared/route-manifest"
import type { ProcedureAccessSpec } from "../shared/device-roles"
import type { WebDecision } from "./route-decisions"

export type WebRouteHandling = "server" | "alias" | "client" | "hide"

export interface RouteTableEntry {
  path: string
  /** The desktop route class; `runtimeTarget` for the desktop's own connection namespace. */
  routeClass: RouteClass | "runtimeTarget"
  web: WebRouteHandling
  /** alias: the server path; client: the handler name. */
  target?: string
  /** hide: why, and in which phase a web substitute lands (null: never). */
  reason?: string
  phase?: 2 | 3 | null
  area?: ProcedureAccessSpec["area"]
  access?: "read" | "write"
}

export interface RouteTableInput {
  manifest: RouteManifest
  /** Procedure paths of the desktop `runtimeTarget` router, prefixed `runtimeTarget.` */
  runtimeTargetPaths: readonly string[]
  areas: Readonly<Record<string, ProcedureAccessSpec>>
  decisions: Readonly<Record<string, WebDecision>>
}

export interface RouteTable {
  entries: RouteTableEntry[]
  /** Procedures that need a web decision and have none. */
  unclassified: string[]
  /** Decisions for paths that do not exist (renamed or removed procedures). */
  stale: string[]
  /** Aliases whose target is not a procedure the server publishes (no device-role entry). */
  brokenAliases: string[]
  /** Published procedures without a device-role entry (owner only on the server). */
  missingArea: string[]
}

export function buildWebRouteTable(input: RouteTableInput): RouteTable {
  const { manifest, runtimeTargetPaths, areas, decisions } = input
  const entries: RouteTableEntry[] = []
  const unclassified: string[] = []
  const brokenAliases: string[] = []
  const missingArea: string[] = []
  const known = new Set<string>([...Object.keys(manifest), ...runtimeTargetPaths])

  const withArea = (entry: RouteTableEntry): RouteTableEntry => {
    const spec = areas[entry.path]
    if (spec) {
      entry.area = Array.isArray(spec.area) ? spec.area[0] : spec.area
      entry.access = spec.access
    }
    return entry
  }

  for (const path of Object.keys(manifest).sort()) {
    const routeClass = manifest[path]!
    if (isPublishedOnServer(path, manifest)) {
      if (!areas[path]) missingArea.push(path)
      entries.push(withArea({ path, routeClass, web: "server" }))
      continue
    }
    entries.push(decisionEntry(path, routeClass, decisions[path], unclassified, brokenAliases, areas))
  }
  for (const path of [...runtimeTargetPaths].sort()) {
    entries.push(decisionEntry(path, "runtimeTarget", decisions[path], unclassified, brokenAliases, areas))
  }
  const stale = Object.keys(decisions).filter((path) => !known.has(path)).sort()
  // A decision for a procedure the server publishes would shadow it silently.
  for (const path of Object.keys(decisions)) {
    if (Object.hasOwn(manifest, path) && isPublishedOnServer(path, manifest)) stale.push(path)
  }
  return { entries, unclassified, stale, brokenAliases, missingArea }
}

function decisionEntry(
  path: string,
  routeClass: RouteTableEntry["routeClass"],
  decision: WebDecision | undefined,
  unclassified: string[],
  brokenAliases: string[],
  areas: RouteTableInput["areas"],
): RouteTableEntry {
  if (!decision) {
    unclassified.push(path)
    return { path, routeClass, web: "hide", reason: "UNCLASSIFIED" }
  }
  if (decision.kind === "alias") {
    if (!areas[decision.to]) brokenAliases.push(`${path} -> ${decision.to}`)
    const spec = areas[decision.to]
    return {
      path,
      routeClass,
      web: "alias",
      target: decision.to,
      ...(spec ? { area: Array.isArray(spec.area) ? spec.area[0] : spec.area, access: spec.access } : {}),
    }
  }
  if (decision.kind === "client") return { path, routeClass, web: "client", target: decision.handler }
  return { path, routeClass, web: "hide", reason: decision.reason, phase: decision.phase }
}

/** The failures that stop the web build. */
export function findUnclassified(table: RouteTable): string[] {
  return [
    ...table.unclassified.map((path) => `unclassified: ${path}`),
    ...table.stale.map((path) => `stale decision: ${path}`),
    ...table.brokenAliases.map((alias) => `broken alias: ${alias}`),
  ]
}

export function summarizeRouteTable(table: RouteTable): Record<string, number> {
  const counts: Record<string, number> = { total: table.entries.length }
  for (const entry of table.entries) counts[entry.web] = (counts[entry.web] ?? 0) + 1
  return counts
}
