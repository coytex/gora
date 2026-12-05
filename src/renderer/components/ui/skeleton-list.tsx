import { Skeleton } from "./skeleton"
import { cn } from "../../lib/utils"

/** Widths of the name bars, cycled so a list of placeholders does not look like a table of equal bars. */
const BAR_WIDTHS = ["w-2/5", "w-3/5", "w-1/2", "w-2/3", "w-[45%]", "w-[55%]"]

export type SkeletonRowsVariant = "folder" | "line" | "chat"

/**
 * Placeholder rows for a list that is still loading. A row has the height and layout of the real one
 * (icon, name, optional chevron), so nothing jumps when the data arrives. The shimmer is the shared
 * `.gora-skeleton` one, which stops under prefers-reduced-motion.
 *
 *   folder  a row of a directory browser (px-3 py-2, icon, name, chevron)
 *   line    a one-line list item (menu, popover, settings list)
 *   chat    a two-line item (title and a quiet second line)
 */
export function SkeletonRows({ rows = 5, variant = "folder", label, className }: {
  rows?: number
  variant?: SkeletonRowsVariant
  /** Announced to screen readers (the rows themselves are aria-hidden). */
  label: string
  className?: string
}) {
  return (
    <div role="status" aria-busy="true" aria-label={label} data-skeleton-list={variant} className={cn("flex flex-col", className)}>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} data-skeleton-row className={cn("flex w-full items-center gap-2 rounded-md px-3", variant === "chat" ? "py-2.5" : "py-2")}>
          {variant === "folder" && <Skeleton className="h-4 w-4 shrink-0" />}
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            {/* text-body is 20 px high: the bar sits in a 20 px line like the real name */}
            <div className="flex h-5 items-center">
              <Skeleton className={cn("h-3.5", BAR_WIDTHS[index % BAR_WIDTHS.length])} />
            </div>
            {variant === "chat" && <Skeleton className="h-3 w-1/3" />}
          </div>
          {variant === "folder" && <Skeleton className="h-4 w-4 shrink-0 opacity-60" />}
        </div>
      ))}
    </div>
  )
}
