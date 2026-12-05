/**
 * The procedure surface the headless server publishes (plan §3.2 step 4).
 *
 * The domain routers of `createAppRouter()` are published per procedure
 * through the route manifest (the procedures' `runsOn` metadata, see
 * src/shared/route-manifest.ts and src/main/lib/trpc/route-manifest.ts),
 * never wholesale, per the design's "Connection and transport" section. Only
 * procedures classified "server" are mounted (plus the split procedures whose
 * server half is the procedure itself); desktop-local and the other split
 * procedures are unreachable here (NOT_FOUND after authentication).
 * Procedures that return decrypted secrets are withheld as well: a server
 * must not ship its provider tokens to a device.
 */
import type { AnyRouter } from "@trpc/server"
import { createAppRouter } from "../main/bootstrap/domain-runtime"
import { mergeRouters, router } from "../main/lib/trpc"
import { pickServerProcedures } from "../main/lib/trpc/pick-server-procedures"
import { buildRouteManifest } from "../main/lib/trpc/route-manifest"
import { SERVER_SECRET_RETURNING, type RouteClass } from "../shared/route-manifest"
import { createRuntimeRouter, type RuntimeRouterDeps } from "./runtime-router"

export type ServerRouterDeps = RuntimeRouterDeps

/** The manifest the server publishes from: `appRouter`'s, secret-returning paths removed. */
export function serverPublishedManifest(appRouter: AnyRouter = createAppRouter()): Record<string, RouteClass> {
  const manifest = buildRouteManifest(appRouter)
  for (const path of SERVER_SECRET_RETURNING) delete manifest[path]
  return manifest
}

export function createServerRouter(deps: ServerRouterDeps) {
  const runtimeRouter = router({ runtime: createRuntimeRouter(deps) })
  const appRouter = createAppRouter()
  const domainRouter = pickServerProcedures(appRouter, serverPublishedManifest(appRouter))
  return mergeRouters(domainRouter, runtimeRouter)
}

export type ServerRouter = ReturnType<typeof createServerRouter>
