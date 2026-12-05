/**
 * `agentSnap.*`: the desktop window answers the agent's `screenshot` / `preview_open` calls (src/main/lib/preview-results/agent-snaps.ts).
 * `pending` hands out what to photograph, `fulfil` returns the picture. Owner windows only, never an agent.
 */
import { TRPCError } from "@trpc/server"
import { Buffer } from "node:buffer"
import { z } from "zod"
import { RESULT_MAX_PNG_BYTES } from "../../../../shared/preview-results"
import { claimAgentSnaps, fulfilAgentSnap } from "../../preview-results/agent-snaps"
import { publicProcedure, router, type Context } from "../index"

function ownerOnly(ctx: Context): void {
  if (ctx.identity.kind === "internal" || ctx.identity.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: "Only the owner's window answers this." })
}

export const agentSnapRouter = router({
  pending: publicProcedure.query(({ ctx }) => {
    ownerOnly(ctx)
    return claimAgentSnaps()
  }),

  fulfil: publicProcedure
    .input(
      z
        .object({
          id: z.string().min(1).max(100),
          ok: z.boolean(),
          code: z.enum(["starting", "failed"]).optional(),
          message: z.string().max(300).optional(),
          png: z.string().max(Math.ceil((RESULT_MAX_PNG_BYTES * 4) / 3) + 8).optional(),
          title: z.string().max(300).optional(),
          url: z.string().max(500).optional(),
        })
        .strict(),
    )
    .mutation(({ ctx, input }) => {
      ownerOnly(ctx)
      if (input.ok && input.png) return { ok: fulfilAgentSnap(input.id, { ok: true, png: Buffer.from(input.png, "base64"), title: input.title ?? "", url: input.url ?? "" }) }
      return { ok: fulfilAgentSnap(input.id, { ok: false, code: input.code ?? "failed", ...(input.message ? { message: input.message } : {}) }) }
    }),
})
