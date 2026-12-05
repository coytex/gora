/**
 * `projectBranches.*`: a project's branches (its git checkouts) as one list, with the owner's labels, a comparison with
 * the main checkout, and the few things the owner does with a branch: create, remove (confirmed, refused while dirty),
 * merge into main (previewed, then confirmed). All plain git on the project's own folders; nothing is pushed.
 * The router is a factory so tests run it against fake lookups and a temporary repository.
 */
import { TRPCError } from "@trpc/server"
import { branchInputs } from "../../../../shared/project-branches"
import { assertDevicePath } from "../../device-file-scope"
import { tm } from "../../i18n"
import { defaultBranchDeps } from "../../project-branches/default-deps"
import * as branches from "../../project-branches/service"
import type { BranchActionDeps } from "../../project-branches/service"
import { publicProcedure, router, type Context } from "../index"

export function createProjectBranchesRouter(makeDeps: () => BranchActionDeps = defaultBranchDeps) {
  const guard = (ctx: Context, projectId: string): BranchActionDeps => {
    const deps = makeDeps()
    const project = deps.project(projectId)
    if (!project) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvMisc.preview.projectNotFound") })
    assertDevicePath(ctx, project.path)
    return deps
  }
  /** Owner-confirmed writes answer with a code the client words; a refused one is a result, not an exception. */
  return router({
    list: publicProcedure.input(branchInputs.list).query(({ ctx, input }) => branches.list(input.projectId, guard(ctx, input.projectId))),

    setMeta: publicProcedure.input(branchInputs.setMeta).mutation(({ ctx, input }) => {
      const { projectId, id, ...patch } = input
      return branches.setMeta(projectId, id, patch, guard(ctx, projectId))
    }),

    compare: publicProcedure.input(branchInputs.compare).query(({ ctx, input }) => branches.compare(input.projectId, input.id, guard(ctx, input.projectId))),

    create: publicProcedure.input(branchInputs.create).mutation(({ ctx, input }) => {
      const { projectId, ...rest } = input
      return branches.create(projectId, rest, guard(ctx, projectId))
    }),

    remove: publicProcedure.input(branchInputs.remove).mutation(({ ctx, input }) => branches.remove(input.projectId, input.id, input.confirm, guard(ctx, input.projectId))),

    mergePreview: publicProcedure.input(branchInputs.mergePreview).query(({ ctx, input }) => branches.mergePreview(input.projectId, input.id, guard(ctx, input.projectId))),

    merge: publicProcedure.input(branchInputs.merge).mutation(({ ctx, input }) => branches.merge(input.projectId, input.id, input.confirm, guard(ctx, input.projectId))),
  })
}

export const projectBranchesRouter = createProjectBranchesRouter()
