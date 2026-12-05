import { memo } from "react"
import type { StructureItemView } from "../../../shared/structure"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { DeviationChip } from "./status-chip"
import { DEVIATION_STYLE, deviationOf, plainTitle } from "./structure-deviation"
import { KIND_ICON } from "./structure-style"

export function itemTitle(item: Pick<StructureItemView, "kind" | "name" | "method" | "path">): { method?: string; text: string } {
  if (item.kind === "endpoint") return { method: item.method, text: item.path ?? item.name }
  return { text: item.name }
}

export function evidenceLabel(item: StructureItemView): string | null {
  const e = item.evidence[0]
  return e ? `${e.file}:${e.line}` : null
}

/** `POST /api/v1/orders` for an endpoint, the table or service name otherwise. */
export function technicalLabel(item: Pick<StructureItemView, "kind" | "name" | "method" | "path">): string {
  return item.kind === "endpoint" && item.method ? `${item.method} ${item.path ?? ""}`.trim() : item.name
}

/** Plain title first: the summary when there is one, else the name; the technical label only when it adds something. */
export function cardTitle(item: Pick<StructureItemView, "kind" | "name" | "method" | "path" | "summary">): { title: string; tech: string | null; mono: boolean } {
  const tech = technicalLabel(item)
  // (a summary that is only a place in code is passed over for the name)
  const summary = plainTitle(item, tech) === tech ? "" : plainTitle(item, tech)
  if (summary) return { title: summary, tech: summary === tech ? null : tech, mono: false }
  return { title: item.kind === "endpoint" ? tech : item.name, tech: null, mono: true }
}

/**
 * One card, shared by the list. Plain title, the technical label small and muted beneath. A card that simply works
 * carries no mark; a deviation is said in words on the right (a card not in code yet also has a dashed outline).
 * No file:line: that lives in the details panel. A card the plan lists that is not in code yet says whether the owner approved it.
 */
export const StructureCard = memo(function StructureCard({
  item,
  selected,
  compact,
  onSelect,
}: {
  item: StructureItemView
  selected?: boolean
  compact?: boolean
  onSelect?: (key: string) => void
}) {
  const t = useT()
  const deviation = deviationOf(item)
  const { title, tech, mono } = cardTitle(item)
  const Icon = item.kind === "link" ? null : KIND_ICON[item.kind]
  return (
    <button
      type="button"
      onClick={onSelect ? () => onSelect(item.key) : undefined}
      aria-pressed={selected}
      data-testid="structure-card"
      data-deviation={deviation ?? "none"}
      data-key={item.key}
      className={cn(
        "flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 text-left transition-colors",
        compact ? "h-full py-1.5" : "py-2",
        deviation === "planned" ? "border border-dashed border-hairline-strong hover:bg-foreground/[0.04]" : "bg-foreground/[0.04] hover:bg-foreground/[0.07]",
        selected && "bg-foreground/[0.10]",
      )}
    >
      {Icon ? <Icon className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground/70" /> : null}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn("min-w-0 truncate text-body text-foreground", mono && "font-mono")} title={title}>{title}</span>
        {tech ? <span className="min-w-0 truncate font-mono text-meta text-muted-foreground" title={tech}>{tech}</span> : null}
      </span>
      {deviation === "planned" && item.planState ? (
        // one chip per row: «предложено» before the approval, «утверждено, не в коде» after it
        <span className={cn("inline-flex min-w-0 flex-shrink-0 items-center gap-1.5 rounded-full px-2 text-meta leading-5", DEVIATION_STYLE.planned.chip)} data-testid="card-plan-state" data-state={item.planState}>
          <span className={cn("h-1.5 w-1.5 flex-shrink-0 rounded-full", DEVIATION_STYLE.planned.dot)} aria-hidden="true" />
          <span className="min-w-0 truncate">{t(item.planState === "approved" ? "structure.card.approvedNotInCode" : "structure.card.proposed")}</span>
        </span>
      ) : deviation ? <DeviationChip deviation={deviation} /> : null}
    </button>
  )
})
