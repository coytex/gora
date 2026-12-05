/**
 * Helpers shared by the desktop halves: server calls with the facade's error
 * mapping, window addressing for dialogs, and the "choose a server
 * directory" refusal that replaces the Mac folder picker in server mode.
 */
import { TRPCError } from "@trpc/server"
import { procedureErrorDataFromError, type Context } from "../../lib/trpc"
import type { DialogWindowId } from "../../runtime/native"
import { assertServerReachable, FACADE_CAUSE, facadeError, toForwardedError, type FacadeCause } from "../facade-router"
import type { SplitDeps } from "./types"
import { tm } from "../../lib/i18n"

/** Plain Russian for the connection failures a desktop half can hit (the facade's own texts are English). */
const CONNECTION_ERROR_KEYS: Partial<Record<FacadeCause, string>> = {
  [FACADE_CAUSE.offline]: "srvConnection.conn.offline",
  [FACADE_CAUSE.unauthenticated]: "srvConnection.conn.unauthenticated",
  [FACADE_CAUSE.versionMismatch]: "srvConnection.conn.versionMismatch",
}

/** The same error with a Russian message when it is a connection failure; anything else unchanged. */
export function inRussian(error: unknown): unknown {
  if (!(error instanceof TRPCError)) return error
  const cause = procedureErrorDataFromError(error)?.cause as FacadeCause | undefined
  const key = cause ? CONNECTION_ERROR_KEYS[cause] : undefined
  return key ? facadeError(cause!, tm(key)) : error
}

/** `client.query` with the facade's reachability check and error mapping. */
export async function serverQuery<T = unknown>(deps: SplitDeps, path: string, input?: unknown, signal?: AbortSignal): Promise<T> {
  try {
    assertServerReachable(deps.client)
    return (await deps.client.query(path, input, signal ? { signal } : undefined)) as T
  } catch (error) {
    throw inRussian(toForwardedError(error))
  }
}

/** `client.mutation` with the facade's reachability check and error mapping. */
export async function serverMutation<T = unknown>(deps: SplitDeps, path: string, input?: unknown, signal?: AbortSignal): Promise<T> {
  try {
    assertServerReachable(deps.client)
    return (await deps.client.mutation(path, input, signal ? { signal } : undefined)) as T
  } catch (error) {
    throw inRussian(toForwardedError(error))
  }
}

/** The window a dialog belongs to: the calling renderer's, else the focused one. */
export function dialogWindowId(ctx: Context): DialogWindowId {
  return ctx.getWindow?.()?.id ?? null
}

/**
 * Server mode has no Mac folder picker for server paths: the renderer
 * browses `projects.listServerDirectories` and calls again with the chosen
 * server path, or moves a Mac folder with `projects.importFromMac`.
 * `what` is the Russian name of the action («Добавить проект»).
 */
export function serverDirectoryRequired(what: string) {
  return facadeError(
    FACADE_CAUSE.directoryRequired,
    tm("srvConnection.conn.directoryRequired", { what }),
  )
}

export const DEFAULT_OAUTH_POLL_MS = 1_500
export const DEFAULT_OAUTH_TIMEOUT_MS = 5 * 60 * 1000

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error("Aborted"))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason instanceof Error ? signal.reason : new Error("Aborted"))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}
