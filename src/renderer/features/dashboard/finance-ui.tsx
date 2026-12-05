import { cn } from "../../lib/utils"

/** Finance surfaces: fills instead of strokes, no shadows. Fields on a page or dialog sit on fill-1; fields inside a fill-1 card sit on the panel. */
export const financeField = "rounded-lg border-0 bg-fill-1 shadow-none"
export const financeFieldOnFill = "rounded-lg border-0 bg-panel shadow-none"
/** Date fields draw their own chrome in global CSS, so the overrides are important. */
export const financeDateField = "w-full !rounded-lg !border-0 !bg-panel !shadow-none"
export const financeDateFieldOnDialog = "w-full !rounded-lg !border-0 !bg-fill-1 !shadow-none"
export const financeTile = "rounded-[14px] bg-fill-1"
export const financeSectionTitle = "text-caption text-muted-foreground"
export const financeRow = "group flex min-h-11 items-center gap-3 rounded-xl px-3 py-1.5 transition-colors hover:bg-fill-1"

/** A small segmented pill: fill-1 track, fill-2 for the pressed option. */
export function PillSwitch<T extends string>({ options, value, onChange, className, "aria-label": ariaLabel }: {
  options: Array<{ value: T; label: string }>
  value: T
  onChange: (value: T) => void
  className?: string
  "aria-label"?: string
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={cn("inline-flex items-center gap-0.5 rounded-full bg-fill-1 p-0.5", className)}>
      {options.map((o) => {
        const active = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(o.value)}
            className={cn(
              "h-6 whitespace-nowrap rounded-full px-3 text-meta font-medium transition-colors",
              active ? "bg-fill-2 text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}
