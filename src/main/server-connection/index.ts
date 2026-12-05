/**
 * Desktop server connection (server-runtime slice S9). Composition root for
 * the pieces in this directory plus the one router the Electron IPC handler
 * serves. Nothing here imports `electron`: the installed runtime provides
 * paths, secrets, events and lifecycle, so the same code runs under vitest.
 *
 * Startup contract (src/main/index.ts): call `initServerConnection()` before
 * anything opens the local database; when the active target is a server, the
 * local database and background runners are skipped
 * and `start()` brings the tunnel/client/events bridge up instead.
 */
import type { AnyRouter } from "@trpc/server"
import type { AnyProcedure } from "@trpc/server/unstable-core-do-not-import"
import { join } from "node:path"
import type { RouteClass } from "../../shared/route-manifest"
import { mergeRouters, router } from "../lib/trpc"
import { buildRouteManifest, getAppRouteManifest } from "../lib/trpc/route-manifest"
import { createAppRouter, type AppRouter } from "../lib/trpc/routers"
import { getRuntime } from "../runtime"
import { ServerConnection, type ServerConnectionOptions } from "./connection"
import { createDesktopFacadeRouter } from "./facade-router"
import { registerActiveRuntimeTarget } from "./registry"
import { createRuntimeTargetRouter, type RuntimeTargetRouter } from "./runtime-router"
import { createServerInstallerRouter } from "./installer-router"
import { buildSplitProcedures, relayMcpOAuthCallback as relayToServer, type SplitDeps } from "./split"

export { ServerConnection, ServerConnectionError } from "./connection"
export type { ConnectInput, ConnectResult, RuntimeTargetStatus } from "./connection"
export { createDesktopFacadeRouter, FACADE_CAUSE } from "./facade-router"
export {
  assertLocalRuntimeTarget,
  getActiveRuntimeTarget,
  getProfileFence,
  isLocalDatabaseAvailable,
  isProfileFenced,
  isServerRuntimeTarget,
} from "./registry"
export { createRuntimeTargetRouter } from "./runtime-router"
export { buildSplitProcedures, IMPLEMENTED_SPLIT_PROCEDURES, pendingSplitProcedures } from "./split"
export type { SplitDeps } from "./split"
export { decideStartupMode } from "./startup-mode"
export type { StartupMode } from "./startup-mode"
export type { RuntimeTarget, ServerRuntimeTarget } from "./store"

let connection: ServerConnection | null = null

/**
 * Create the process-wide connection (loads the persisted target and the
 * local profile's transfer fence) and record both for `isServerRuntimeTarget()`
 * / `isProfileFenced()`. Idempotent; tests may pass options to inject a store,
 * tunnel factory or fetch.
 */
export function initServerConnection(options: ServerConnectionOptions = {}): ServerConnection {
  if (!connection) {
    connection = new ServerConnection(options)
    registerActiveRuntimeTarget(connection.getActiveTarget(), connection.getProfileFence())
  }
  return connection
}

export function getServerConnection(): ServerConnection {
  if (!connection) throw new Error("Server connection not initialized")
  return connection
}

/** The app router with `runtimeTarget.*` mounted beside it (local semantics). */
export function createLocalDesktopRouter(serverConnection: ServerConnection) {
  return mergeRouters(
    createAppRouter(),
    router({ runtimeTarget: createRuntimeTargetRouter(serverConnection), serverInstaller: createServerInstallerRouter(serverConnection) }),
  )
}

/**
 * Manifest for the desktop router: app procedures plus runtimeTarget.*, read
 * from the procedures' metadata (every runtimeTarget procedure is desktop-local).
 * Without a router the classification is read from a fresh router; no live
 * connection is needed because no handler runs.
 */
export function desktopRouteManifest(localRouter?: AnyRouter): Record<string, RouteClass> {
  if (localRouter) return buildRouteManifest(localRouter)
  const runtimeTarget = createRuntimeTargetRouter(connection ?? (null as unknown as ServerConnection))
  const serverInstaller = createServerInstallerRouter(connection ?? (null as unknown as ServerConnection))
  return { ...getAppRouteManifest(), ...buildRouteManifest(router({ runtimeTarget, serverInstaller })) }
}

/** What the renderer talks to: AppRouter plus the runtimeTarget namespace. */
export type DesktopRouter = AppRouter & { runtimeTarget: RuntimeTargetRouter }

/**
 * What the desktop halves of split procedures need from a started server
 * connection (S16): the tRPC client, the authenticated resource fetch (token
 * added inside the connection), this Mac's native ops and the per-server
 * asset cache under userData. `overrides` are for tests.
 */
export function createSplitDeps(serverConnection: ServerConnection, overrides: Partial<SplitDeps> = {}): SplitDeps {
  const target = serverConnection.getActiveTarget()
  const client = serverConnection.getClient()
  if (target.kind !== "server" || !client) {
    throw new Error("createSplitDeps: the active target must be a started server connection")
  }
  const runtime = getRuntime()
  return {
    client,
    fetchResource: (path, init) => serverConnection.fetchServerResource(path, init),
    native: runtime.native,
    cacheDir: join(runtime.host.paths.userData, "cache", "assets", target.serverId),
    log: (message) => console.log(message),
    ...overrides,
  }
}

/** The desktop halves bound to this connection, keyed by procedure path. */
export function createSplitProcedures(
  serverConnection: ServerConnection,
  overrides: Partial<SplitDeps> = {},
): Record<string, AnyProcedure> {
  return buildSplitProcedures(createSplitDeps(serverConnection, overrides))
}

/**
 * An MCP OAuth callback this Mac received (deep link or the loopback
 * listener) while Gora runs on a server: hand `code`/`state` to the server
 * that owns the pending flow. Resolves false on the local target (the local
 * handler applies) or before the connection exists.
 */
export async function relayMcpOAuthCallback(code: string, state: string): Promise<boolean> {
  const serverConnection = connection
  if (!serverConnection || serverConnection.getActiveTarget().kind !== "server") return false
  const client = serverConnection.getClient()
  if (!client) return false
  const { accepted } = await relayToServer({ client }, code, state)
  if (!accepted) console.warn(`[server-connection] the server had no pending MCP OAuth flow for state ${state.slice(0, 8)}…`)
  return true
}

/**
 * The router `createIPCHandler` serves. Local target: the merged router
 * itself. Fenced local target (profile moved to a server, 5.2): the facade
 * with every domain procedure refused (`PROFILE_FENCED`) and only desktop-local
 * ones served, so nothing can open the local database. Server target: the
 * facade that forwards server-classified procedures and mounts the desktop
 * halves of split ones.
 */
export function createDesktopRouter(serverConnection: ServerConnection = getServerConnection()): AnyRouter {
  const localRouter = createLocalDesktopRouter(serverConnection)
  const target = serverConnection.getActiveTarget()
  if (target.kind === "local") {
    const fence = serverConnection.getProfileFence()
    if (!fence) return localRouter
    return createDesktopFacadeRouter({ localRouter, target, profileFence: fence, manifest: desktopRouteManifest(localRouter) })
  }
  const serverClient = serverConnection.getClient()
  if (!serverClient) {
    throw new Error("createDesktopRouter: start the server connection before building the facade")
  }
  return createDesktopFacadeRouter({
    localRouter,
    target,
    serverClient,
    manifest: desktopRouteManifest(localRouter),
    splitProcedures: createSplitProcedures(serverConnection),
  })
}
