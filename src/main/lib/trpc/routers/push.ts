/**
 * `push.*`: a paired phone registers the UnifiedPush endpoint it got from its distributor app (or takes it back). The server then
 * sends a content-free wake-up there when something new waits for the owner while the phone is not connected (src/main/lib/push).
 * Answers carry codes, no text.
 */
import { z } from "zod"
import { checkPushEndpoint, PUSH_ENDPOINT_MAX } from "../../../../shared/push-endpoint"
import { hasEndpoint, pokeWaitingPush, registerEndpoint, unregisterEndpoint } from "../../push"
import { pushAllowsPrivate } from "../../push/wake"
import { publicProcedure, router, type Context } from "../index"

/** The device the call comes from: a paired phone (a device token, or its locked-assistant token). */
export function pushDeviceOf(ctx: Pick<Context, "identity">): string | null {
  const identity = ctx.identity
  if (identity.kind === "device") return identity.deviceId
  if (identity.kind === "agent" && identity.deviceId) return identity.deviceId
  return null
}

export const pushRouter = router({
  register: publicProcedure.input(z.object({ endpoint: z.string().min(1).max(PUSH_ENDPOINT_MAX) }).strict()).mutation(({ ctx, input }) => {
    const deviceId = pushDeviceOf(ctx)
    if (!deviceId) return { ok: false as const, code: "no-device" as const }
    const check = checkPushEndpoint(input.endpoint, { allowPrivate: pushAllowsPrivate() })
    if (!check.ok) return { ok: false as const, code: check.reason }
    registerEndpoint(deviceId, input.endpoint)
    pokeWaitingPush()
    return { ok: true as const }
  }),

  unregister: publicProcedure.mutation(({ ctx }) => {
    const deviceId = pushDeviceOf(ctx)
    if (!deviceId) return { ok: false as const, code: "no-device" as const }
    unregisterEndpoint(deviceId)
    return { ok: true as const }
  }),

  status: publicProcedure.query(({ ctx }) => {
    const deviceId = pushDeviceOf(ctx)
    return { registered: deviceId ? hasEndpoint(deviceId) : false }
  }),
})
