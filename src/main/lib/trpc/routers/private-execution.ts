import { TRPCError } from "@trpc/server"
import { observable } from "@trpc/server/observable"
import { z } from "zod"
import { publicProcedure, router, type Context } from ".."
import { privateTaskInputSchema } from "../../private-execution/contracts"
import type { PrivateExecutionService } from "../../private-execution/service"

const runIdSchema = z.object({ runId: z.string().min(1).max(256) }).strict()
export function createPrivateExecutionRouter(
  getService: () => PrivateExecutionService | undefined,
) {
  function service(ctx: Context) {
    const value = getService()
    if (!value)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Private execution unavailable",
      })
    if (
      ctx.identity.kind !== "local-renderer" &&
      !(
        ctx.identity.kind === "device" &&
        value.authorizeDevice(ctx.identity.deviceId)
      )
    )
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Private tasks require an authenticated owner device",
      })
    return value
  }
  return router({
    list: publicProcedure.query(({ ctx }) => service(ctx).list()),
    catalog: publicProcedure.query(({ ctx }) => service(ctx).catalog()),
    start: publicProcedure
      .input(privateTaskInputSchema)
      .mutation(({ ctx, input }) => {
        const value = service(ctx),
          identity = { ...ctx.identity }
        return value.start(input, () => {
          if (
            identity.kind === "local-renderer" ||
            (identity.kind === "device" &&
              value.authorizeDevice(identity.deviceId))
          )
            return true
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "PRIVATE_OWNER_NOT_AUTHORIZED",
          })
        })
      }),
    cancel: publicProcedure
      .input(runIdSchema)
      .mutation(({ ctx, input }) => service(ctx).cancel(input.runId)),
    forget: publicProcedure
      .input(runIdSchema)
      .mutation(({ ctx, input }) => service(ctx).forget(input.runId)),
    output: publicProcedure
      .input(runIdSchema)
      .query(({ ctx, input }) => service(ctx).output(input.runId)),
    changes: publicProcedure.subscription(({ ctx }) => {
      const value = service(ctx)
      return observable<{ changed: true }>((emit) =>
        value.subscribe(() => emit.next({ changed: true })),
      )
    }),
  })
}
let configured: (() => PrivateExecutionService | undefined) | undefined
export function configurePrivateExecution(
  getService: () => PrivateExecutionService | undefined,
) {
  configured = getService
}
export const privateExecutionRouter = createPrivateExecutionRouter(() =>
  configured?.(),
)
