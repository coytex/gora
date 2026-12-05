/**
 * Desktop halves of "split" procedures (server-runtime slice S16, plan §4.2,
 * §8 row S16; design "Connection and transport").
 *
 * A split procedure runs in two places when Gora runs on a server:
 *
 *   Mac (this directory)         native step — picker, save dialog, browser,
 *                                Finder — then bytes up through the resumable
 *                                upload API or down through GET /assets/:id
 *   server (the app routers)     the procedure that takes ids only
 *                                (`uploadId`, `assetId`, entry/space/project
 *                                ids, server paths it validates itself)
 *
 * Rules every half here follows: a Mac path never travels to the server
 * (uploads carry bytes + sha256, project import takes a *server* directory);
 * Mac credentials are never read or uploaded (provider login runs on the
 * server, the Mac only opens a URL / shows a code); a cancelled picker
 * returns the procedure's own "cancelled" shape without a server call.
 *
 * Each module exports `Record<path, SplitProcedureFactory>`; `./index.ts`
 * builds them with the live `SplitDeps` and the facade mounts them under the
 * unchanged procedure paths, so the renderer's `AppRouter` type stays.
 */
import type { AnyProcedure } from "@trpc/server/unstable-core-do-not-import"
import type { NativeOps } from "../../runtime/native"
import type { FacadeServerClient } from "../facade-router"

/**
 * Authenticated fetch of a non-tRPC server path (`/uploads…`, `/assets/:id`).
 * The implementation (ServerConnection.fetchServerResource) adds the bearer
 * token and protocol header inside the main process; nothing here sees them.
 */
export type ServerResourceFetch = (
  path: string,
  init?: { method?: string; headers?: Record<string, string>; body?: BodyInit | null; signal?: AbortSignal },
) => Promise<Response>

export interface SplitDeps {
  client: FacadeServerClient
  fetchResource: ServerResourceFetch
  native: NativeOps
  /** `${userData}/cache/assets/<serverId>`: downloaded assets for "open"/"reveal" (never a mount point). */
  cacheDir: string
  log: (message: string) => void
  /** Tunables (tests shorten them). */
  timing?: {
    /** Poll interval while waiting for a server-owned OAuth flow (default 1500 ms). */
    oauthPollMs?: number
    /** Give up waiting for the OAuth callback (default 5 min, like lib/mcp-auth). */
    oauthTimeoutMs?: number
    /** Upload chunk size (default 4 MiB). */
    uploadChunkBytes?: number
  }
}

export type SplitProcedureFactory = (deps: SplitDeps) => AnyProcedure

export type SplitProcedureFactories = Readonly<Record<string, SplitProcedureFactory>>
