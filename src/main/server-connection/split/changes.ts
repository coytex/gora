/**
 * `changes.createPR` desktop half (S16): the server pushes the branch and
 * computes the GitHub compare URL (`git` runs where the worktree is); a
 * headless server answers `opened: false`, and the Mac opens the URL.
 */
import { z } from "zod"
import { publicProcedure } from "../../lib/trpc"
import { serverMutation } from "./common"
import type { SplitProcedureFactories } from "./types"

interface CreatePrResult {
  success: boolean
  url: string
  opened?: boolean
}

export const changesSplit: SplitProcedureFactories = {
  "changes.createPR": (deps) =>
    publicProcedure.input(z.object({ worktreePath: z.string() })).mutation(async ({ input }) => {
      const result = await serverMutation<CreatePrResult>(deps, "changes.createPR", { worktreePath: input.worktreePath })
      if (result?.success && result.opened === false && result.url) {
        await deps.native.openExternal(result.url)
        return { ...result, opened: true }
      }
      return result
    }),
}
