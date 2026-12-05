import { useRef, type KeyboardEvent, type ReactNode } from "react"
import { cn } from "../../lib/utils"

function moveFocus(event: KeyboardEvent<HTMLElement>, root: HTMLElement | null, select: (index: number) => void, current: number, count: number) {
  const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0
  const next = event.key === "Home" ? 0 : event.key === "End" ? count - 1 : step ? (current + step + count) % count : -1
  if (next < 0 || count === 0) return
  event.preventDefault()
  select(next)
  requestAnimationFrame(() => root?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus())
}

/**
 * The switch of a few tools drawn as icons: every option has its own icon, and only the chosen one also shows its name
 * (the others keep it as a tooltip and an accessible name).
 */
export function IconSwitch<T extends string>({ options, value, onChange, "aria-label": ariaLabel, className }: {
  options: Array<{ value: T; label: string; icon: ReactNode }>
  value: T
  onChange: (value: T) => void
  "aria-label": string
  className?: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const current = Math.max(0, options.findIndex((option) => option.value === value))
  return (
    <div
      ref={root}
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn("studio-switch", className)}
      onKeyDown={(event) => moveFocus(event, root.current, (index) => onChange(options[index]!.value), current, options.length)}
    >
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={option.label}
            title={active ? undefined : option.label}
            tabIndex={active ? 0 : -1}
            data-value={option.value}
            className={cn("studio-switch-option", active && "is-on")}
            onClick={() => onChange(option.value)}
          >
            {option.icon}
            {active && <span>{option.label}</span>}
          </button>
        )
      })}
    </div>
  )
}

/** One choice out of a short list, as pills (aspect ratio, resolution, how many, how long). */
export function ChipGroup<T extends string | number>({ label, options, value, onChange, format, name }: {
  label: string
  options: readonly T[]
  value: T | null
  onChange: (value: T) => void
  format?: (value: T) => string
  /** For tests and styles: data-studio-param. */
  name: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const current = Math.max(0, value === null ? 0 : options.indexOf(value))
  return (
    <div className="studio-field" data-studio-param={name}>
      <div className="studio-label">{label}</div>
      <div
        ref={root}
        role="radiogroup"
        aria-label={label}
        className="studio-chips"
        onKeyDown={(event) => moveFocus(event, root.current, (index) => onChange(options[index]!), current, options.length)}
      >
        {options.map((option, index) => {
          const active = option === value
          return (
            <button
              key={String(option)}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={active || (value === null && index === 0) ? 0 : -1}
              className={cn("studio-chip", active && "is-on")}
              onClick={() => onChange(option)}
            >
              {format ? format(option) : String(option)}
            </button>
          )
        })}
      </div>
    </div>
  )
}
