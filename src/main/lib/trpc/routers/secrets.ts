import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { publicProcedure, router } from "../index"
import { deleteSecret, listSecrets, setSecret, usage, SecretError } from "../../secrets/store"

/**
 * Owner-only vault management. Write-only: no procedure returns a secret value or its fingerprint
 * (SecretMeta = name, scope, last four characters and dates). Errors are bare codes that never echo input.
 * Agent tokens are refused here and by the default-deny scope list.
 */
const ownerProcedure = publicProcedure.use(({ ctx, next }) => {
  if (ctx.identity.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: "Secrets are owner-only" })
  return next()
})

function fail(error: unknown): never {
  if (error instanceof TRPCError) throw error
  if (error instanceof SecretError) {
    throw new TRPCError({ code: error.code === "NOT_FOUND" ? "NOT_FOUND" : error.code === "UNAVAILABLE" ? "PRECONDITION_FAILED" : "BAD_REQUEST", message: error.code })
  }
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Secret operation failed" })
}

export const secretsRouter = router({
  list: ownerProcedure
    .input(z.object({ projectId: z.string().min(1).optional(), includeAllProjects: z.boolean().optional() }).optional())
    .query(({ input }) => {
      try { return listSecrets(input ?? {}) } catch (e) { return fail(e) }
    }),

  /** Create or replace (same scope, project and name). The value is write-only. */
  set: ownerProcedure
    .input(z.object({
      name: z.string().min(1).max(64),
      value: z.string().min(1).max(20_000),
      scope: z.enum(["project", "global"]),
      projectId: z.string().min(1).optional(),
    }))
    .mutation(({ input }) => {
      try { return setSecret({ ...input, tool: "settings" }) } catch (e) { return fail(e) }
    }),

  delete: ownerProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(({ input }) => {
      try { return { ok: deleteSecret(input.id) as boolean } } catch (e) { return fail(e) }
    }),

  usage: ownerProcedure
    .input(z.object({ id: z.string().min(1).optional(), limit: z.number().int().min(1).max(200).optional() }).optional())
    .query(({ input }) => {
      try { return usage(input ?? {}) } catch (e) { return fail(e) }
    }),
})
