import { router, publicProcedure } from "../index"
import {
  getSuperpowersStatus,
  updateSuperpowers,
} from "../../agent-skills/superpowers"

/**
 * Superpowers install/update. Fetching is manual only (user-triggered) — nothing
 * runs automatically.
 */
export const superpowersRouter = router({
  status: publicProcedure.query(() => getSuperpowersStatus()),
  update: publicProcedure.mutation(() => updateSuperpowers()),
})
