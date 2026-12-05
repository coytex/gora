/**
 * What the owner is shown about the state of a card: only deviations, each with a short reason. A card that simply
 * works (in code, with or without a plan) carries no mark at all. Pure, shared by the map, the data view and the cards.
 */
import type { OwnerStatus, StructureItemView, StructureStatus } from "../../../shared/structure"

export type Deviation = "diverged" | "changing" | "planned"
export const DEVIATION_ORDER: readonly Deviation[] = ["diverged", "changing", "planned"]

/** The deviation of a card, or null when there is nothing to tell. A difference from the plan wins over the status. */
export function deviationOf(item: Pick<StructureItemView, "status" | "diff">): Deviation | null {
  if (item.status === "diverged" || item.diff.some((d) => d.kind !== "extra_in_code")) return "diverged"
  if (item.status === "in_work") return "changing"
  if (item.status === "draft") return "planned"
  return null
}

/** Deviation of a bare status (a process lists its endpoints by status only). */
export function deviationOfStatus(status: StructureStatus): Deviation | null {
  return status === "diverged" ? "diverged" : status === "in_work" ? "changing" : status === "draft" ? "planned" : null
}

export function countDeviations(items: readonly Pick<StructureItemView, "status" | "diff" | "kind">[]): Record<Deviation, number> {
  const out: Record<Deviation, number> = { diverged: 0, changing: 0, planned: 0 }
  for (const item of items) {
    if (item.kind === "link") continue
    const d = deviationOf(item)
    if (d) out[d] += 1
  }
  return out
}

/**
 * The look of a node on the map and in the data view: «found in code» is a working card, not something that needs
 * attention, so only a card that differs from its plan is amber and only a card not in code yet is dashed.
 */
export const shownStatus = (s: StructureStatus): OwnerStatus => (s === "diverged" ? "attention" : s === "draft" || s === "in_work" ? "planned" : "ok")

export const DEVIATION_LABEL_KEY: Record<Deviation, string> = {
  diverged: "structure.deviation.diverged",
  changing: "structure.deviation.changing",
  planned: "structure.deviation.planned",
}

/** Fills, no strokes: amber for a difference, the accent dot for work in progress, muted for a plan. */
export const DEVIATION_STYLE: Record<Deviation, { chip: string; dot: string }> = {
  diverged: { chip: "bg-amber-500/15 text-amber-700 dark:text-amber-400", dot: "bg-amber-500" },
  changing: { chip: "bg-foreground/[0.07] text-foreground", dot: "bg-primary" },
  planned: { chip: "bg-foreground/[0.05] text-muted-foreground", dot: "bg-muted-foreground/50" },
}

/** A summary that is only a place in code (`views.py:953`) names nothing to the owner. */
const CODE_SPOT = /^[\w./\\-]+\.\w{1,5}:\d+(-\d+)?$/
/**
 * The plain title of an item: what it does (its summary), else what it is called, else its technical label. A summary
 * that is only a place in code is passed over.
 */
export function plainTitle(item: { summary?: string | null; name?: string | null }, tech: string): string {
  const said = (item.summary ?? "").trim()
  if (said && !CODE_SPOT.test(said)) return said
  const named = (item.name ?? "").trim()
  return named && named !== tech && !CODE_SPOT.test(named) ? named : tech
}
