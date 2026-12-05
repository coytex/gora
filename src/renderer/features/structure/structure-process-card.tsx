import { memo } from "react"
import { EyeOff, Eye } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import type { OwnerStatus, ProcessView } from "../../../shared/structure"
import { DeviationChip } from "./status-chip"
import { DEVIATION_ORDER, deviationOfStatus, type Deviation } from "./structure-deviation"

/** Status as a 6 px dot: filled for working and attention, a dashed ring for planned. */
const DOT: Record<OwnerStatus, string> = {
  ok: "bg-emerald-500",
  planned: "border border-dashed border-muted-foreground bg-transparent",
  attention: "bg-amber-500",
}

export function ProcessDot({ status, className }: { status: OwnerStatus; className?: string }) {
  return <span className={cn("inline-block h-1.5 w-1.5 flex-shrink-0 rounded-full", DOT[status], className)} data-status={status} data-testid="process-dot" aria-hidden="true" />
}

/** How many actions of a process deviate, by reason. Actions that simply work are not counted. */
export function processDeviations(process: Pick<ProcessView, "endpoints">): { deviation: Deviation; count: number }[] {
  const counts: Record<Deviation, number> = { diverged: 0, changing: 0, planned: 0 }
  for (const e of process.endpoints) {
    const d = deviationOfStatus(e.status)
    if (d) counts[d] += 1
  }
  return DEVIATION_ORDER.filter((d) => counts[d] > 0).map((deviation) => ({ deviation, count: counts[deviation] }))
}

/** The line under a process name: how many steps, then only what deviates, in words. */
export function ProcessState({ process }: { process: ProcessView }) {
  const t = useT()
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted-foreground" data-testid="process-headline">
      <span>{process.stepCount > 0 ? t("structure.proc.stepsCount", { count: process.stepCount }) : t("structure.proc.noSteps")}</span>
      {processDeviations(process).map(({ deviation, count }) => <DeviationChip key={deviation} deviation={deviation} count={count} />)}
    </span>
  )
}

/** A process as a plain card: the name and one line about it. Nothing is said about a process that simply works. */
export const ProcessCard = memo(function ProcessCard({
  process,
  onOpen,
  onToggleHidden,
  dimmed,
}: {
  process: ProcessView
  onOpen: (id: string) => void
  onToggleHidden?: (process: ProcessView) => void
  dimmed?: boolean
}) {
  const t = useT()
  const planned = process.stepCount > 0 && process.endpoints.length > 0 && process.endpoints.every((e) => e.status === "draft")
  return (
    <div className={cn("group relative", dimmed && "opacity-75")}>
      <button
        type="button"
        onClick={() => onOpen(process.id)}
        data-testid="process-card"
        data-process={process.id}
        className={cn(
          "flex w-full min-w-0 flex-col gap-1 rounded-lg px-3 py-2.5 text-left transition-colors",
          planned ? "border border-dashed border-hairline-strong hover:bg-foreground/[0.04]" : "bg-foreground/[0.04] hover:bg-foreground/[0.07]",
          process.hidden && "opacity-60",
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground">{process.name}</span>
          {process.hidden ? <span className="flex-shrink-0 text-meta text-muted-foreground">{t("structure.proc.hidden")}</span> : null}
        </span>
        <ProcessState process={process} />
      </button>
      {onToggleHidden ? (
        <button
          type="button"
          title={process.hidden ? t("structure.proc.unhide") : t("structure.proc.hide")}
          aria-label={process.hidden ? t("structure.proc.unhide") : t("structure.proc.hide")}
          data-testid="process-toggle-hidden"
          className="absolute right-1.5 top-1.5 hidden h-5 w-5 items-center justify-center rounded-sm bg-background text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground focus-visible:flex group-hover:flex"
          onClick={() => onToggleHidden(process)}
        >
          {process.hidden ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
        </button>
      ) : null}
    </div>
  )
})
