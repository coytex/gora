import type { StructureItemView } from "../../../shared/structure"

/** The server never makes more tasks than this in one go (src/main/lib/structure/plan-build.ts); the preview words it. */
export const MAX_BUILD_TASKS_SHOWN = 12

/**
 * What the plan holds, counted from the cards: how many are planned, how many of those are already in code, how many are
 * still missing, and how many of the missing the owner approved. The last is the server's own rule for what it builds
 * (planned, approved, not in code, nobody working on it, links not counted), so the number on the button is the number
 * of cards the agent will get.
 */
export function planStats(items: readonly Pick<StructureItemView, "kind" | "planned" | "inCode" | "status" | "planState">[]): { total: number; inCode: number; missing: number; buildable: number } {
  let total = 0
  let inCode = 0
  let missing = 0
  let buildable = 0
  for (const i of items) {
    if (i.kind === "link" || !i.planned) continue
    total++
    if (i.inCode) inCode++
    else if (i.status === "draft") {
      missing++
      if (i.planState === "approved") buildable++
    }
  }
  return { total, inCode, missing, buildable }
}
