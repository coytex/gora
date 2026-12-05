import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"
import { DEVIATION_LABEL_KEY, DEVIATION_STYLE, type Deviation } from "./structure-deviation"

/** A deviation said in words: a dot and the short reason on a quiet fill. With `count` it reads «reason · N». */
export function DeviationChip({ deviation, count, className }: { deviation: Deviation; count?: number; className?: string }) {
  const t = useT()
  const style = DEVIATION_STYLE[deviation]
  return (
    <span className={cn("inline-flex min-w-0 flex-shrink-0 items-center gap-1.5 rounded-full px-2 text-meta leading-5", style.chip, className)} data-testid="structure-deviation-chip" data-deviation={deviation}>
      <span className={cn("h-1.5 w-1.5 flex-shrink-0 rounded-full", style.dot)} aria-hidden="true" />
      <span className="min-w-0 truncate">{t(DEVIATION_LABEL_KEY[deviation])}</span>
      {count !== undefined ? <span className="flex-shrink-0 tabular-nums">{count}</span> : null}
    </span>
  )
}
