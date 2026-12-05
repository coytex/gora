import type { LimitsOverview } from "../../../../shared/usage-limits"
import { getUsageLimits, refreshUsageLimits } from "../../usage-limits/runtime"
import { publicProcedure, router } from "../index"

const empty = (): LimitsOverview => ({ providers: [], at: Date.now() })

/**
 * Usage limits of the providers Gora runs on (src/main/lib/usage-limits).
 * Device-friendly: plain data, no secrets; live updates arrive on the
 * `limits:changed` / `limits:alert` runtime events.
 */
export const limitsRouter = router({
  overview: publicProcedure.query(async (): Promise<LimitsOverview> => (await getUsageLimits()?.overview()) ?? empty()),
  /** Read every source again now (each at most once per 10 s). */
  refresh: publicProcedure.mutation(async (): Promise<LimitsOverview> => {
    await refreshUsageLimits()
    return (await getUsageLimits()?.overview()) ?? empty()
  }),
})
