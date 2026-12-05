import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { isStandingGrant } from "../../../../shared/executor-protocol"
import { router, publicProcedure, type Context } from "../index"
import type { ExecutorEndpoint } from "../../../../server/mac-executor/endpoint"
import { tm } from "../../i18n"

/** Owner devices only (phone, the desktop through its server connection).
 * Agent tokens and internal callers never reach Mac status, history or Stop. */
function requireOwnerDevice(ctx: Context): void {
  if (ctx.identity.kind !== "device" && ctx.identity.kind !== "local-renderer") throw new TRPCError({ code: "FORBIDDEN", message: tm("srvConnection.macExecutor.ownerDevices") })
}
const deviceIdSchema = z.string().min(1).max(256)

/** Device-facing status, history and Stop. Agent execution binds trusted task
 * context via runtime-capability-tools; nothing here creates or extends a
 * grant: turning access on stays on the Mac itself. */
export function createMacExecutorRouter(getEndpoint: () => ExecutorEndpoint | undefined) {
  return router({
    /** With deviceId: this API device's own pairing status (legacy shape plus mode).
     * Without: every paired Mac with connection, mode and deadline. */
    status: publicProcedure.input(z.object({ deviceId: deviceIdSchema.optional() }).strict().optional()).query(({ input, ctx }) => {
      requireOwnerDevice(ctx)
      const endpoint = getEndpoint()
      if (input?.deviceId) {
        if (ctx.identity.kind !== "device") throw new TRPCError({ code: "FORBIDDEN" })
        if (!endpoint) return { available: false, connected: false }
        // The API identity is authorized by the server's endpoint pairing registry.
        const status = endpoint.deviceStatus(ctx.identity.deviceId, input.deviceId)
        const mode = status.paired ? endpoint.listDevices(ctx.identity.deviceId).find(device => device.deviceId === input.deviceId)?.mode : undefined
        return { available: true, ...status, ...(mode ? { mode: mode.mode, deadlineAt: mode.deadlineAt } : {}) }
      }
      if (!endpoint) return { available: false, connected: false, devices: [] }
      const now = Date.now(), grants = endpoint.ledger.listGrants().filter(entry => entry.state !== "ended")
      const devices = endpoint.listDevices().map(device => {
        const own = grants.filter(entry => entry.grant.deviceId === device.deviceId)
        return {
          deviceId: device.deviceId,
          connected: device.connected,
          /** "unknown": an older Mac build that does not report its mode. */
          mode: device.mode?.mode ?? (device.connected ? "unknown" as const : "offline" as const),
          scopes: device.mode?.scopes ?? [],
          deadlineAt: device.mode?.deadlineAt ?? null,
          vaultPaused: device.mode?.vaultPaused ?? false,
          /** «Стоп» sent but not yet confirmed by the Mac (it is offline or reconnecting). */
          stopPending: device.stopPending === true,
          activeGrants: own.filter(entry => entry.state === "active").length,
          grants: own.map(entry => ({ grantId: entry.grant.grantId, scopes: [...entry.grant.scopes], state: entry.state, standing: isStandingGrant(entry.grant), remainingMs: Math.max(0, entry.grant.deadlineAt - now), runId: entry.grant.runId, chatId: entry.grant.chatId })),
        }
      })
      return { available: true, connected: devices.some(device => device.connected), devices }
    }),
    /** Recent agent actions on the Mac, newest first. */
    activity: publicProcedure.input(z.object({ limit: z.number().int().min(1).max(200).optional(), before: z.number().int().nonnegative().optional(), deviceId: deviceIdSchema.optional() }).strict().optional()).query(({ input, ctx }) => {
      requireOwnerDevice(ctx)
      const endpoint = getEndpoint()
      if (!endpoint) return { available: false, entries: [] }
      return { available: true, entries: endpoint.activity.list({ limit: input?.limit ?? 50, ...(input?.before !== undefined ? { before: input.before } : {}), ...(input?.deviceId ? { deviceId: input.deviceId } : {}) }) }
    }),
    /** «Стоп» from anywhere: ends every grant at once and tells the Mac to
     * revoke and leave standing mode (delivered on reconnect if it is offline). */
    stopAll: publicProcedure.input(z.object({ deviceId: deviceIdSchema.optional(), source: z.enum(["phone", "desktop"]).optional() }).strict().optional()).mutation(({ input, ctx }) => {
      requireOwnerDevice(ctx)
      const endpoint = getEndpoint()
      if (!endpoint) return { available: false, devices: 0, revoked: 0, delivered: 0, pending: 0, message: tm("srvConnection.macExecutor.noControl") }
      const result = endpoint.stopAll(input?.source ?? (ctx.identity.kind === "local-renderer" ? "desktop" : "phone"), input?.deviceId)
      const pending = Math.max(0, result.devices - result.delivered)
      // Grants on the server end either way; an offline Mac switches standing mode off when it connects.
      const message = result.devices === 0 ? tm("srvConnection.macExecutor.noMacs") : pending > 0 ? tm("srvConnection.macExecutor.stopPending") : tm("srvConnection.macExecutor.stopped")
      return { available: true, ...result, pending, message }
    }),
  })
}
