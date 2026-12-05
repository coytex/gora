import type { AnyRouter } from "@trpc/server"
import {
  createRouterFactory,
  type AnyProcedure,
  type inferRouterRootTypes,
} from "@trpc/server/unstable-core-do-not-import"
import { isPublishedOnServer, type RouteManifest } from "../../../shared/route-manifest"

/**
 * Rebuild from tRPC 11's flattened procedure map, preserving nested callers and
 * the source configuration/middleware. Unclassified routes and split routes
 * without a server half (SPLIT_SERVER_HALVES) are deliberately excluded. Only
 * a fresh procedure map is written here.
 */
export function pickServerProcedures<TRouter extends AnyRouter>(
  appRouter: TRouter,
  manifest: RouteManifest,
) {
  const selected: Record<string, AnyProcedure> = Object.create(null)
  // tRPC types this map as the nested record, but its runtime keys are dotted
  // full procedure paths (including procedures merged via router spreads).
  const procedures = appRouter._def.procedures as Record<string, AnyProcedure>
  for (const [path, procedure] of Object.entries(procedures)) {
    if (!isPublishedOnServer(path, manifest)) continue

    selected[path] = procedure
  }

  // tRPC accepts dotted keys and resolves nested callers by full path. Keeping
  // them flat also preserves valid overlapping names such as "a" and "a.b",
  // without ever writing a child property onto an original procedure object.
  return createRouterFactory<inferRouterRootTypes<TRouter>>(appRouter._def._config)(selected)
}
