import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { STANDING_DURATION_OPTIONS, STANDING_SCOPES, scopeSchema } from "../../../../shared/executor-protocol"
import { getLocalExecutorControls } from "../../mac-executor/local-controls"
import { desktopLocalProcedure, router, type Context } from "../index"
import { getLocalExecutorStatus } from "./runtime-services"
import { tm } from "../../i18n"
import { isUserFacingError } from "../../user-facing-error"

function requireOwnerRenderer(ctx: Context): void {
  if (ctx.identity.kind !== "local-renderer" || ctx.identity.windowId === null) throw new TRPCError({ code: "FORBIDDEN", message: tm("srvConnection.macExecutorLocal.windowOnly") })
}
function controls() {
  const value = getLocalExecutorControls()
  if (!value) throw new TRPCError({ code: "PRECONDITION_FAILED", message: tm("srvConnection.macExecutorLocal.unavailable") })
  return value
}
/** Errors the controls worded for the owner (in any language) pass through; raw system errors are hidden behind a generic one. */
export async function ownerFacing<T>(action: () => Promise<T>): Promise<T> {
  try { return await action() } catch (error) {
    const message = isUserFacingError(error) || error instanceof TRPCError ? error.message : tm("srvConnection.macExecutorLocal.changeFailed")
    throw new TRPCError({ code: "BAD_REQUEST", message })
  }
}

/** Status plus the standing-mode controls of this Mac's own executor. Approval,
 * pairing and Stop stay on owner main-frame IPC. Switching standing mode on is
 * confirmed by the owner in a native macOS dialog before anything is stored;
 * pause and switch-off only remove authority. Never published by the server. */
export function createMacExecutorLocalRouter() {
  return router({
    status: desktopLocalProcedure.query(({ ctx }) => {
      requireOwnerRenderer(ctx)
      const state = getLocalExecutorControls()?.getState() ?? getLocalExecutorStatus()
      return state ? { enabled: state.enabled, connection: state.connection, grants: state.grants, pairedServer: state.pairedServer, standing: state.standing, serverSupportsStanding: state.serverSupportsStanding === true, error: state.error } : { enabled: false, connection: "stopped", grants: [], serverSupportsStanding: false }
    }),
    setStanding: desktopLocalProcedure.input(z.union([
      z.object({ scopes: z.array(scopeSchema).min(1).max(STANDING_SCOPES.length), duration: z.enum(STANDING_DURATION_OPTIONS) }).strict(),
      z.null(),
    ])).mutation(({ input, ctx }) => {
      requireOwnerRenderer(ctx)
      return ownerFacing(async () => { await controls().setStanding(input); return { ok: true } })
    }),
    // The owner starts it from Settings; it needs no server and touches only a scratch folder of the app's own data directory
    filesSelfTest: desktopLocalProcedure.mutation(({ ctx }) => {
      requireOwnerRenderer(ctx)
      return ownerFacing(() => controls().filesSelfTest())
    }),
    pauseForVault: desktopLocalProcedure.mutation(({ ctx }) => {
      requireOwnerRenderer(ctx)
      return ownerFacing(async () => { await controls().pauseForVault(); return { ok: true } })
    }),
    resumeAfterVault: desktopLocalProcedure.mutation(({ ctx }) => {
      requireOwnerRenderer(ctx)
      return ownerFacing(async () => { await controls().resumeAfterVault(); return { ok: true } })
    }),
  })
}
export const macExecutorLocalRouter = createMacExecutorLocalRouter()
