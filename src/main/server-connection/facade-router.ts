/**
 * Desktop facade router (server-runtime slice S9, plan §6.1/6.2).
 *
 * The renderer keeps its Electron `ipcLink` and its `AppRouter` type; the main
 * process is the only place that knows where procedures run:
 *
 *   local target  → the original router object, untouched (zero behavior change)
 *   server target → one router with the same procedure paths where, per the
 *                   route manifest (the procedures' `runsOn` metadata):
 *                   desktop-local → the original procedure object
 *                   server        → a generated forwarder (query / mutation /
 *                                   subscription by the original type) that
 *                                   calls the server through the ServerClient
 *                   split         → the hand-written desktop half from
 *                                   `splitProcedures` (./split, S16: native
 *                                   step on the Mac, upload/download by id,
 *                                   server procedure with ids only); without
 *                                   one → PRECONDITION_FAILED, data.cause
 *                                   "SPLIT_NOT_IMPLEMENTED"
 *                   unclassified  → PRECONDITION_FAILED, "UNCLASSIFIED_ROUTE"
 *
 * While the server is unreachable every forwarder throws PRECONDITION_FAILED
 * with data.cause "SERVER_OFFLINE" ("SERVER_UNAUTHENTICATED" /
 * "SERVER_VERSION_MISMATCH" when that is the reason). Errors the server
 * returned keep their tRPC code and the `capability`/`cause` data they carried.
 * Nothing the facade returns or throws contains the device token: inputs and
 * outputs pass through as-is, and the client never exposes it.
 */
import { TRPCClientError } from "@trpc/client"
import { TRPCError, type AnyRouter } from "@trpc/server"
import { observable } from "@trpc/server/observable"
import { TRPC_ERROR_CODES_BY_KEY, type TRPC_ERROR_CODE_KEY } from "@trpc/server/rpc"
import {
  createRouterFactory,
  type AnyProcedure,
  type inferRouterRootTypes,
} from "@trpc/server/unstable-core-do-not-import"
import type { RouteClass } from "../../shared/route-manifest"
import type { TransferFence } from "../lib/transfer/fence"
import { ProcedureErrorData, publicProcedure } from "../lib/trpc"
import { buildRouteManifest } from "../lib/trpc/route-manifest"
import { classifyClientError, type ServerClient } from "./client"
import type { RuntimeTarget } from "./store"

export const FACADE_CAUSE = {
  offline: "SERVER_OFFLINE",
  unauthenticated: "SERVER_UNAUTHENTICATED",
  versionMismatch: "SERVER_VERSION_MISMATCH",
  split: "SPLIT_NOT_IMPLEMENTED",
  unclassified: "UNCLASSIFIED_ROUTE",
  /** A server-mode picker procedure was called without a server directory (S16). */
  directoryRequired: "SERVER_DIRECTORY_REQUIRED",
  /**
   * Local target whose profile was moved to a server by a verified transfer
   * (5.2): the local database is never opened, so every domain procedure
   * (server / split classified) is refused until the owner connects.
   */
  fenced: "PROFILE_FENCED",
} as const

export type FacadeCause = (typeof FACADE_CAUSE)[keyof typeof FACADE_CAUSE]

/** The part of ServerClient the facade needs (tests pass a fake). */
export type FacadeServerClient = Pick<ServerClient, "getState" | "getLastError" | "query" | "mutation" | "subscription">

export interface DesktopFacadeOptions<TRouter extends AnyRouter> {
  localRouter: TRouter
  target: RuntimeTarget
  /** Required for a server target. */
  serverClient?: FacadeServerClient | null
  /** Defaults to the manifest built from `localRouter`'s procedure metadata. */
  manifest?: Readonly<Record<string, RouteClass>>
  /**
   * Desktop halves of split procedures by path (S16, `./split`), built with
   * the live connection's deps. A split path without one is refused.
   */
  splitProcedures?: Readonly<Record<string, AnyProcedure>>
  /**
   * Only consulted for a LOCAL target: the profile's transfer fence. With one,
   * the facade serves desktop-local procedures and refuses everything that
   * would touch the (absent) local database with `PROFILE_FENCED`.
   */
  profileFence?: TransferFence | null
  log?: (message: string) => void
}

export function facadeError(cause: FacadeCause, message: string): TRPCError {
  return new TRPCError({
    code: "PRECONDITION_FAILED",
    message,
    cause: new ProcedureErrorData({ cause }),
  })
}

/** Throw unless the client may try the server right now. */
export function assertServerReachable(client: FacadeServerClient): void {
  switch (client.getState()) {
    case "connected":
    case "connecting":
      return
    case "offline":
      throw facadeError(FACADE_CAUSE.offline, `The Gora server is unreachable${suffix(client)}`)
    case "unauthenticated":
      throw facadeError(FACADE_CAUSE.unauthenticated, `This device is not accepted by the Gora server${suffix(client)}`)
    case "version-mismatch":
      throw facadeError(FACADE_CAUSE.versionMismatch, `The Gora server speaks another protocol version${suffix(client)}`)
  }
}

function suffix(client: FacadeServerClient): string {
  const error = client.getLastError()
  return error ? ` (${error})` : ""
}

const SERVER_DATA_KEYS = ["capability", "cause", "role", "area", "reason"] as const

/**
 * Turn what the ServerClient threw into the TRPCError the renderer should see.
 * Transport failures become the facade's precondition errors; server-side
 * errors keep their code, message and allow-listed data. The TRPCClientError
 * itself (with its response metadata) is never attached as `cause`.
 */
export function toForwardedError(error: unknown): TRPCError {
  if (error instanceof TRPCError) return error
  const classified = classifyClientError(error)
  switch (classified.kind) {
    case "offline":
      return facadeError(FACADE_CAUSE.offline, `The Gora server is unreachable (${classified.message})`)
    case "unauthenticated":
      return facadeError(FACADE_CAUSE.unauthenticated, "This device is not accepted by the Gora server")
    case "version-mismatch":
      return facadeError(FACADE_CAUSE.versionMismatch, "The Gora server speaks another protocol version")
    case "procedure": {
      const code: TRPC_ERROR_CODE_KEY =
        classified.code && Object.hasOwn(TRPC_ERROR_CODES_BY_KEY, classified.code)
          ? (classified.code as TRPC_ERROR_CODE_KEY)
          : "INTERNAL_SERVER_ERROR"
      const data: Record<string, unknown> = { remote: true }
      for (const key of SERVER_DATA_KEYS) {
        const value = classified.data?.[key]
        if (value !== undefined) data[key] = value
      }
      const message =
        error instanceof TRPCClientError || error instanceof Error ? error.message : String(error)
      return new TRPCError({ code, message, cause: new ProcedureErrorData(data, message) })
    }
  }
}

const passthrough = (value: unknown) => value

/** A procedure of the original type that answers through the server client. */
export function createForwarder(
  path: string,
  type: AnyProcedure["_def"]["type"],
  client: FacadeServerClient,
): AnyProcedure {
  const base = publicProcedure.input(passthrough)
  switch (type) {
    case "query":
      return base.query(async ({ input, signal }) => {
        assertServerReachable(client)
        try {
          return await client.query(path, input, signal ? { signal } : undefined)
        } catch (error) {
          throw toForwardedError(error)
        }
      }) as unknown as AnyProcedure
    case "mutation":
      return base.mutation(async ({ input, signal }) => {
        assertServerReachable(client)
        try {
          return await client.mutation(path, input, signal ? { signal } : undefined)
        } catch (error) {
          throw toForwardedError(error)
        }
      }) as unknown as AnyProcedure
    case "subscription":
      return base.subscription(({ input }) => {
        assertServerReachable(client)
        return observable<unknown>((emit) => {
          const subscription = client.subscription(path, input, {
            onData: (value) => emit.next(value),
            onError: (error) => emit.error(toForwardedError(error)),
            onComplete: () => emit.complete(),
          })
          return () => subscription.unsubscribe()
        })
      }) as unknown as AnyProcedure
  }
}

/** A procedure of the original type that always fails with the given cause. */
export function createRefusingProcedure(
  path: string,
  type: AnyProcedure["_def"]["type"],
  cause: FacadeCause,
  message: string,
): AnyProcedure {
  const base = publicProcedure.input(passthrough)
  const fail = () => {
    throw facadeError(cause, `${message} (${path})`)
  }
  switch (type) {
    case "query":
      return base.query(fail) as unknown as AnyProcedure
    case "mutation":
      return base.mutation(fail) as unknown as AnyProcedure
    case "subscription":
      return base.subscription(fail) as unknown as AnyProcedure
  }
}

/**
 * Build the router the Electron IPC handler serves. The result has exactly the
 * procedure paths of `localRouter`, so the renderer's `AppRouter` type stays.
 */
export function createDesktopFacadeRouter<TRouter extends AnyRouter>(
  options: DesktopFacadeOptions<TRouter>,
): TRouter {
  const { localRouter, target } = options
  const fence = target.kind === "local" ? options.profileFence ?? null : null
  if (target.kind === "local" && !fence) return localRouter

  const client = options.serverClient ?? null
  if (target.kind === "server" && !client) throw new Error("A server target needs a server client")
  const manifest = options.manifest ?? buildRouteManifest(localRouter)
  const log = options.log ?? ((message: string) => console.warn(message))
  const fencedMessage = fence
    ? `This profile was moved to a server by transfer ${fence.transferId}; connect Gora to the server to continue`
    : null

  const splitProcedures = options.splitProcedures ?? {}
  const procedures = localRouter._def.procedures as Record<string, AnyProcedure>
  const selected: Record<string, AnyProcedure> = Object.create(null)
  const unclassified: string[] = []
  const pendingSplit: string[] = []
  const counts = { local: 0, server: 0, split: 0, fenced: 0 }

  for (const [path, procedure] of Object.entries(procedures)) {
    const type = procedure._def.type
    const classification = Object.hasOwn(manifest, path) ? manifest[path] : undefined
    switch (classification) {
      case "desktop-local":
        selected[path] = procedure
        counts.local += 1
        break
      case "server":
        if (fencedMessage) {
          selected[path] = createRefusingProcedure(path, type, FACADE_CAUSE.fenced, fencedMessage)
          counts.fenced += 1
          break
        }
        selected[path] = createForwarder(path, type, client!)
        counts.server += 1
        break
      case "split": {
        if (fencedMessage) {
          // The desktop half ends in a server call there is no connection for.
          selected[path] = createRefusingProcedure(path, type, FACADE_CAUSE.fenced, fencedMessage)
          counts.fenced += 1
          break
        }
        const desktopHalf = Object.hasOwn(splitProcedures, path) ? splitProcedures[path] : undefined
        if (desktopHalf && desktopHalf._def.type === type) {
          selected[path] = desktopHalf
          counts.split += 1
          break
        }
        if (desktopHalf) {
          log(
            `[server-connection] split procedure ${path} is a ${desktopHalf._def.type} but the app router has a ${type}; refusing it`,
          )
        }
        pendingSplit.push(path)
        selected[path] = createRefusingProcedure(
          path,
          type,
          FACADE_CAUSE.split,
          "This operation is not available with a server runtime yet",
        )
        break
      }
      default:
        unclassified.push(path)
        selected[path] = createRefusingProcedure(
          path,
          type,
          FACADE_CAUSE.unclassified,
          "This procedure has no route classification",
        )
    }
  }
  if (unclassified.length > 0) {
    log(
      `[server-connection] ${unclassified.length} procedure(s) have no route classification and are refused in server mode: ${unclassified.join(", ")}`,
    )
  }
  log(
    fence
      ? `[server-connection] facade router (profile fenced by transfer ${fence.transferId}): ${counts.local} desktop-local, ${counts.fenced} refused until connected`
      : `[server-connection] facade router: ${counts.server} forwarded, ${counts.local} desktop-local, ${counts.split} split` +
          (pendingSplit.length > 0 ? `, ${pendingSplit.length} split pending (${pendingSplit.join(", ")})` : ""),
  )

  // Same config (transformer, error formatter) as the original router; the
  // dotted keys resolve by full path exactly like pick-server-procedures.
  return createRouterFactory<inferRouterRootTypes<TRouter>>(localRouter._def._config)(selected) as unknown as TRouter
}
