import { cn } from "../../../lib/utils"

/**
 * Numbered pins: the small round numbers that tie a line of a detail panel to the place it speaks of (a block of a screen
 * sketch, a step of a flow). The marker is drawn over the thing; the list says what each number means.
 */
export interface Pin {
  /** The number shown: the pins of a panel count from 1 in the order of the list. */
  n: number
  id: string
  label: string
  detail?: string
}

/** The round number itself. `active` is the pin that is looked at (brand blue); the rest are quiet. */
export function PinMarker({ n, active, className }: { n: number; active?: boolean; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-4 min-w-4 flex-shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-medium leading-none tabular-nums",
        active ? "bg-[#0034FF] text-white" : "bg-foreground/[0.1] text-foreground",
        className,
      )}
      data-testid="canvas-pin"
      data-active={active ? "true" : undefined}
    >
      {n}
    </span>
  )
}

/** The legend of the pins: one row per pin, the number then its words. A row is a button when `onPick` is given. */
export function PinList({ pins, activeId, onPick, ariaLabel }: { pins: readonly Pin[]; activeId?: string | null; onPick?: (id: string) => void; ariaLabel?: string }) {
  if (pins.length === 0) return null
  return (
    <ol className="flex min-w-0 flex-col gap-0.5" aria-label={ariaLabel} data-testid="canvas-pin-list">
      {pins.map((pin) => {
        const body = (
          <>
            <PinMarker n={pin.n} active={pin.id === activeId} className="mt-0.5" />
            <span className="flex min-w-0 flex-col text-left">
              <span className="break-words text-body text-foreground">{pin.label}</span>
              {pin.detail ? <span className="break-words text-meta text-muted-foreground">{pin.detail}</span> : null}
            </span>
          </>
        )
        return (
          <li key={pin.id} data-testid="canvas-pin-row" data-pin={pin.id}>
            {onPick ? (
              <button type="button" className={cn("flex w-full min-w-0 items-start gap-2 rounded-md px-1.5 py-1 hover:bg-foreground/[0.05]", pin.id === activeId && "bg-foreground/[0.06]")} aria-pressed={pin.id === activeId} onClick={() => onPick(pin.id)}>
                {body}
              </button>
            ) : (
              <div className="flex min-w-0 items-start gap-2 px-1.5 py-1">{body}</div>
            )}
          </li>
        )
      })}
    </ol>
  )
}
