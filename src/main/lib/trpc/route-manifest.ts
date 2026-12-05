/**
 * The route manifest, generated from a router's procedures.
 *
 * Each procedure carries its class as metadata (`.meta({ runsOn })`, see
 * src/shared/route-manifest.ts); a procedure without it runs on the server.
 * Walking the flattened procedure map of tRPC 11 covers nested routers and
 * spreads, so the manifest always names exactly the real procedures.
 */
import type { AnyRouter } from "@trpc/server"
import type { AnyProcedure } from "@trpc/server/unstable-core-do-not-import"
import {
  DEFAULT_ROUTE_CLASS,
  ROUTE_CLASSES,
  type ProcedureMeta,
  type RouteClass,
  type RouteManifest,
} from "../../../shared/route-manifest"
import { createAppRouter } from "./routers"

/** The class a procedure's metadata declares, or the server default. */
export function routeClassOf(procedure: AnyProcedure): RouteClass {
  const meta = procedure._def.meta as ProcedureMeta | undefined
  const runsOn = meta?.runsOn
  if (runsOn === undefined) return DEFAULT_ROUTE_CLASS
  if (!ROUTE_CLASSES.includes(runsOn)) {
    throw new Error(`Procedure metadata runsOn=${String(runsOn)} is not a route class`)
  }
  return runsOn
}

/** Procedure path → class for every procedure of `router` (sorted by path). */
export function buildRouteManifest(router: AnyRouter): Record<string, RouteClass> {
  const manifest: Record<string, RouteClass> = {}
  const procedures = router._def.procedures as Record<string, AnyProcedure>
  for (const path of Object.keys(procedures).sort()) manifest[path] = routeClassOf(procedures[path]!)
  return manifest
}

let appManifest: RouteManifest | null = null

/**
 * The manifest of `createAppRouter()`, built once. Callers that hold the
 * router instance they mount should prefer `buildRouteManifest(router)`.
 */
export function getAppRouteManifest(): RouteManifest {
  if (!appManifest) appManifest = Object.freeze(buildRouteManifest(createAppRouter()))
  return appManifest
}
