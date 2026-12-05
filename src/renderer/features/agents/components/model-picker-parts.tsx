import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react"
import { CheckIcon, IconChevronDown } from "../../../components/ui/icons"
import { cn } from "../../../lib/utils"

type PickerTriggerProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string
  /** The secondary control (reasoning): muted, no chevron. */
  quiet?: boolean
  leading?: ReactNode
  /** Only the leading icon shows; the label stays for screen readers (pair it with a tooltip `title`). */
  iconOnly?: boolean
}

/** One of the composer's model controls: provider · model, then reasoning. */
export const PickerTrigger = forwardRef<HTMLButtonElement, PickerTriggerProps>(function PickerTrigger(
  { label, quiet = false, leading, iconOnly = false, className, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      className={cn(
        "flex min-w-0 items-center gap-1 rounded-md py-1 text-body outline-offset-2 transition-[background-color,color] duration-150 ease-out hover:bg-muted/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70 disabled:pointer-events-none disabled:opacity-50",
        quiet ? "text-muted-foreground hover:text-foreground" : "text-foreground",
        iconOnly && leading ? "px-1.5" : "px-2",
        className,
      )}
      {...props}
    >
      {leading}
      <span className={iconOnly && leading ? "sr-only" : "truncate"}>{label}</span>
      {!quiet && <IconChevronDown className="size-3 shrink-0 opacity-50" />}
    </button>
  )
})

/** The quiet «·» between the provider and the model controls. */
export function PickerDot() {
  return <span aria-hidden="true" className="-mx-1 shrink-0 text-body text-muted-foreground">·</span>
}

export function PickerHeading({ children }: { children: ReactNode }) {
  return <div className="px-3 pb-1 pt-2 text-meta font-medium text-muted-foreground">{children}</div>
}

/** A list row: the name, an optional second line or right-hand hint, and a check on the current choice. */
export function OptionRow({ label, detail, hint, selected = false, leading }: {
  label: string
  detail?: string | null
  hint?: string | null
  selected?: boolean
  /** A brand mark or glyph before the name (the provider list). */
  leading?: ReactNode
}) {
  return (
    <>
      {leading}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {detail && <span className="block truncate text-meta text-muted-foreground">{detail}</span>}
      </span>
      {hint && <span className="shrink-0 text-meta text-muted-foreground">{hint}</span>}
      {selected && <CheckIcon className="size-4 shrink-0" />}
    </>
  )
}
