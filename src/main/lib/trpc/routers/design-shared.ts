/**
 * What the `design.*` sub-routers share: the input pieces, the owner-only procedure, the project lookup (with the device
 * path check) and the store-error mapping. Every design-*.ts router imports from here, so none of them needs design.ts.
 */
import { TRPCError } from "@trpc/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { assertDevicePath } from "../../device-file-scope"
import { getDatabase, projects } from "../../db"
import { tm } from "../../i18n"
import { DesignStoreError } from "../../design/store"
import { isStructureEnabled } from "../../structure/kv-store"
import { APPROVAL_STAGES } from "../../../../shared/design"
import { publicProcedure, type Context } from "../index"

export const projectId = z.string().min(1).max(200)
export const stage = z.enum(APPROVAL_STAGES)

export const ownerProcedure = publicProcedure.use(({ ctx, next }) => {
  // i18n-ignore
  if (ctx.identity.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: "Design approval is owner-only" })
  return next()
})

export function projectOf(ctx: Context, id: string) {
  const project = getDatabase().select({ id: projects.id, path: projects.path }).from(projects).where(eq(projects.id, id)).get()
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvMisc.preview.projectNotFound") })
  assertDevicePath(ctx, project.path)
  return project
}

export function requireEnabled(id: string) {
  // i18n-ignore
  if (!isStructureEnabled(id)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The structure map is off for this project" })
}

export function storeError(error: unknown): never {
  if (error instanceof DesignStoreError) throw new TRPCError({ code: "PRECONDITION_FAILED", message: error.message })
  throw error
}
