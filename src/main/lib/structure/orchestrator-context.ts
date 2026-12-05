/**
 * What the project's main agent is told about the backend plan: whether the owner approved it (and which revision) and how
 * many cards are targets, so it does not build drafts and knows what is still missing. Model-facing text, and empty for a
 * project that does not use the structure tab or has no plan. Never throws: a failure here must not break a turn.
 */
import { isStructureEnabled } from "./kv-store"
import { missingItems } from "./plan-build"
import { buildStructureView } from "./view"

export interface PlanContextCounts {
  approvedRev: number | null
  approved: { total: number; endpoints: number; tables: number; other: number }
  proposed: number
  missing: number
}

export function planContextCounts(view: ReturnType<typeof buildStructureView>): PlanContextCounts | null {
  if (!view.plan.exists) return null
  const cards = view.items.filter((i) => i.kind !== "link" && i.planned)
  const approved = cards.filter((i) => i.planState === "approved")
  return {
    approvedRev: view.plan.approvedRev,
    approved: {
      total: approved.length,
      endpoints: approved.filter((i) => i.kind === "endpoint").length,
      tables: approved.filter((i) => i.kind === "table").length,
      other: approved.filter((i) => i.kind !== "endpoint" && i.kind !== "table").length,
    },
    proposed: cards.length - approved.length,
    missing: missingItems(view).length,
  }
}

export function renderPlanContext(c: PlanContextCounts): string {
  const head = "# Backend plan (structure tab)" // i18n-ignore
  if (c.approvedRev === null) {
    return `${head}\nThe owner has NOT approved the plan: its ${c.proposed} cards are drafts, not targets. Do not build them or call them agreed; ask the owner to approve in the structure tab if the work depends on them.` // i18n-ignore
  }
  const lines = [
    head,
    `Approved plan revision: r${c.approvedRev}. Targets (approved cards): ${c.approved.total} (${c.approved.endpoints} endpoints, ${c.approved.tables} tables, ${c.approved.other} other); ${c.missing} of them have no code yet.`, // i18n-ignore
    c.proposed > 0 ? `${c.proposed} more cards were added or changed after the approval: they are drafts, not targets until the owner approves again.` : "", // i18n-ignore
    "Read the cards with the structure tool (action get, planState approved); the owner builds the missing ones with «build the missing» or you delegate them as tasks.", // i18n-ignore
  ]
  return lines.filter(Boolean).join("\n")
}

export function planContextSection(projectId: string): string {
  try {
    if (!isStructureEnabled(projectId)) return ""
    const counts = planContextCounts(buildStructureView(projectId))
    return counts ? renderPlanContext(counts) : ""
  } catch {
    return ""
  }
}
