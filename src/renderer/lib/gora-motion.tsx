/**
 * Gora's motion language for guided flows (the first-run wizard and the server installer): the standard easing and
 * durations of the rest of the app (`--ease-out` 0.2/0/0/1, 150-300 ms), slide-and-fade between steps in the direction
 * of navigation, staggered rows, status marks that morph, a progress bar and a breathing mark.
 *
 * `prefers-reduced-motion` (motion's `useReducedMotion`) turns every movement into a plain crossfade: the pure
 * `*Plan` functions below are what the components feed to motion, so the rule is tested without a DOM.
 */
import { AnimatePresence, motion, useIsPresent, useReducedMotion, type Transition, type Variants } from "motion/react"
import { useEffect, useState, type ReactNode } from "react"
import { cn } from "./utils"

/** `--ease-out` of globals.css. */
export const GORA_EASE = [0.2, 0, 0, 1] as const
export const GORA_DURATION = { fast: 0.15, base: 0.22, slow: 0.3 } as const
/** Distance a step travels while it fades, in px. */
export const STEP_SHIFT = 14

export function transitionOf(duration: number): Transition {
  return { duration, ease: GORA_EASE }
}

export type StepDirection = 1 | -1

export interface StepPlan {
  variants: Variants
  /** Seconds a step takes to enter / leave. */
  enter: number
  exit: number
}

/** Slide + fade along the navigation direction; reduced motion: opacity only, no offset. */
export function stepPlan(reduced: boolean): StepPlan {
  const shift = reduced ? 0 : STEP_SHIFT
  return {
    variants: {
      enter: (direction: StepDirection) => ({ opacity: 0, x: direction * shift }),
      center: { opacity: 1, x: 0 },
      exit: (direction: StepDirection) => ({ opacity: 0, x: direction * -shift, transition: { duration: GORA_DURATION.fast, ease: GORA_EASE } }),
    },
    enter: GORA_DURATION.base,
    exit: GORA_DURATION.fast,
  }
}

/** Delay of the nth row of a staggered list (capped, so a long list does not crawl); none with reduced motion. */
export function staggerDelay(index: number, reduced: boolean): number {
  if (reduced) return 0
  return Math.min(index, 8) * 0.04
}

/** Width of a progress bar from done/total, in percent (never past 100, never backwards below 0). */
export function progressPercent(done: number, total: number): number {
  if (!(total > 0)) return 0
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)))
}

/**
 * One screen of a flow: the old one fades and shifts out while the new one slides in from the side navigation moves to,
 * at the same time (popLayout takes the leaving screen out of the flow), so there is never an empty frame. The whole
 * change takes `enter` seconds; the new screen is delayed a hair so the two do not sit on top of each other.
 */
export function StepTransition({ stepKey, direction = 1, children, className }: { stepKey: string; direction?: StepDirection; children: ReactNode; className?: string }) {
  const reduced = useReducedMotion() === true
  const plan = stepPlan(reduced)
  return (
    <div className="relative">
      <AnimatePresence mode="popLayout" initial={false} custom={direction}>
        <motion.div
          key={stepKey}
          custom={direction}
          variants={plan.variants}
          initial="enter"
          animate="center"
          exit="exit"
          transition={{ ...transitionOf(plan.enter), delay: reduced ? 0 : 0.05 }}
          className={className}
          data-motion={reduced ? "reduced" : "full"}
        >
          <LeavingGuard>{children}</LeavingGuard>
        </motion.div>
      </AnimatePresence>
    </div>
  )
}

/** How long a leaving step may stay on screen before it is hidden outright (the exit itself takes ~0.3 s). */
export const LEAVING_HIDE_MS = 700

/**
 * A step that is leaving can never be clicked or focused: with `popLayout` it stays laid over the new step until its
 * exit finishes, and an exit that never finishes (a window hidden mid-animation, steps changing quickly) used to leave an
 * invisible screen on top that swallowed every click; the installer's «Продолжить» on «Готово» did nothing. It is
 * inert at once and hidden outright if it is still there after LEAVING_HIDE_MS.
 */
export function LeavingGuard({ children }: { children: ReactNode }) {
  const present = useIsPresent()
  const [hidden, setHidden] = useState(false)
  useEffect(() => {
    if (present) {
      setHidden(false)
      return
    }
    const timer = setTimeout(() => setHidden(true), LEAVING_HIDE_MS)
    return () => clearTimeout(timer)
  }, [present])
  return (
    <div
      inert={!present}
      aria-hidden={present ? undefined : true}
      data-step-leaving={present ? undefined : "true"}
      style={present ? undefined : { pointerEvents: "none", visibility: hidden ? "hidden" : undefined }}
    >
      {children}
    </div>
  )
}

/** A row that appears after its siblings (list order = delay). */
export function StaggerItem({ index, children, className, ...rest }: { index: number; children: ReactNode; className?: string } & Record<`data-${string}`, string | undefined>) {
  const reduced = useReducedMotion() === true
  return (
    <motion.li
      layout={reduced ? false : "position"}
      initial={{ opacity: 0, y: reduced ? 0 : 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...transitionOf(GORA_DURATION.base), delay: staggerDelay(index, reduced) }}
      className={className}
      {...rest}
    >
      {children}
    </motion.li>
  )
}

export type MarkStatus = "ok" | "warn" | "fail" | "running" | "pending" | "skipped"

const MARK_COLOR: Record<MarkStatus, string> = {
  ok: "text-positive",
  warn: "text-warning",
  fail: "text-negative",
  running: "text-primary dark:text-[#8aa3ff]",
  pending: "text-muted-foreground",
  skipped: "text-muted-foreground",
}

/**
 * A 16 px status mark. A change of status crossfades and scales the new mark in; the check draws itself, the warning
 * and the cross pop. `running` is a spinner arc that turns (a static arc with reduced motion).
 */
export function StatusMark({ status, className }: { status: MarkStatus; className?: string }) {
  const reduced = useReducedMotion() === true
  const draw = (delay = 0) => ({
    initial: { pathLength: reduced ? 1 : 0, opacity: reduced ? 0 : 1 },
    animate: { pathLength: 1, opacity: 1 },
    transition: { duration: reduced ? GORA_DURATION.fast : GORA_DURATION.slow, ease: GORA_EASE, delay: reduced ? 0 : delay },
  })
  return (
    <span className={cn("relative inline-flex h-4 w-4 items-center justify-center", MARK_COLOR[status], className)} data-mark={status} aria-hidden>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={status}
          className="absolute inset-0 flex items-center justify-center"
          initial={{ opacity: 0, scale: reduced ? 1 : 0.6 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: reduced ? 1 : 0.6 }}
          transition={transitionOf(GORA_DURATION.fast)}
        >
          <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
            {status === "ok" && <motion.path d="M3.5 8.5l3 3 6-6.5" {...draw()} />}
            {status === "warn" && (
              <>
                <motion.path d="M8 2.5L14 13H2L8 2.5z" {...draw()} />
                <motion.path d="M8 6.5v3M8 11.5h.01" {...draw(0.1)} />
              </>
            )}
            {status === "fail" && (
              <>
                <motion.circle cx="8" cy="8" r="6" {...draw()} />
                <motion.path d="M8 4.9v3.5M8 10.9h.01" {...draw(0.08)} />
              </>
            )}
            {status === "running" && (
              <>
                <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeOpacity={0.2} />
                <motion.path d="M8 2.5a5.5 5.5 0 015.5 5.5" animate={reduced ? undefined : { rotate: 360 }} transition={{ duration: 0.9, ease: "linear", repeat: Infinity }} style={{ originX: "8px", originY: "8px" }} />
              </>
            )}
            {status === "pending" && <circle cx="8" cy="8" r="2" fill="currentColor" stroke="none" fillOpacity={0.3} />}
            {status === "skipped" && <path d="M5 8h6" strokeOpacity={0.6} />}
          </svg>
        </motion.span>
      </AnimatePresence>
    </span>
  )
}

/** A thin bar; `value` 0-100 eases to its width. With `indeterminate` a short segment runs along it (a still half bar with reduced motion). */
export function ProgressBar({ value = 0, indeterminate, className, label }: { value?: number; indeterminate?: boolean; className?: string; label?: string }) {
  const reduced = useReducedMotion() === true
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={indeterminate ? undefined : value} className={cn("h-0.5 w-full overflow-hidden rounded-full bg-hairline", className)}>
      {indeterminate ? (
        <motion.div
          className="h-full rounded-full bg-primary"
          style={{ width: reduced ? "40%" : "35%" }}
          animate={reduced ? undefined : { x: ["-100%", "300%"] }}
          transition={{ duration: 1.4, ease: GORA_EASE, repeat: Infinity }}
        />
      ) : (
        <motion.div className="h-full rounded-full bg-primary" initial={false} animate={{ width: `${value}%` }} transition={transitionOf(GORA_DURATION.slow)} />
      )}
    </div>
  )
}

/** The brand mark's disc: breathes slowly while `active` (probing or installing); a still ring with reduced motion. */
export function BreathingDisc({ active, done, children, className }: { active?: boolean; done?: boolean; children: ReactNode; className?: string }) {
  const reduced = useReducedMotion() === true
  const breathe = Boolean(active) && !reduced
  return (
    <span className={cn("relative flex h-10 w-10 items-center justify-center", className)} data-breathing={active ? "true" : "false"}>
      <motion.span
        aria-hidden
        className="absolute inset-0 rounded-full bg-primary/25"
        initial={false}
        animate={breathe ? { scale: [1, 1.35, 1], opacity: [0.5, 0, 0.5] } : { scale: 1, opacity: active ? 0.35 : 0 }}
        transition={breathe ? { duration: 2.4, ease: "easeInOut", repeat: Infinity } : transitionOf(GORA_DURATION.base)}
      />
      <motion.span
        className="relative flex h-10 w-10 items-center justify-center rounded-full bg-primary"
        initial={false}
        animate={breathe ? { scale: [1, 1.05, 1] } : { scale: 1 }}
        transition={breathe ? { duration: 2.4, ease: "easeInOut", repeat: Infinity } : transitionOf(GORA_DURATION.base)}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={done ? "check" : "logo"}
            className="flex items-center justify-center"
            initial={{ opacity: 0, scale: reduced ? 1 : 0.7 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: reduced ? 1 : 0.7 }}
            transition={transitionOf(GORA_DURATION.fast)}
          >
            {done ? <CompletionCheck /> : children}
          </motion.span>
        </AnimatePresence>
      </motion.span>
    </span>
  )
}

/** A white check that draws itself once (300 ms; already drawn with reduced motion). */
export function CompletionCheck({ className }: { className?: string }) {
  const reduced = useReducedMotion() === true
  return (
    <svg viewBox="0 0 20 20" className={cn("h-5 w-5 text-white", className)} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden data-completion-check>
      <motion.path d="M4.5 10.5l3.5 3.5 7.5-8" initial={{ pathLength: reduced ? 1 : 0 }} animate={{ pathLength: 1 }} transition={{ duration: reduced ? 0 : GORA_DURATION.slow, ease: GORA_EASE, delay: reduced ? 0 : 0.08 }} />
    </svg>
  )
}

/** The completion mark outside the wizard (Settings dialog): a small primary disc with the drawn check. */
export function CompletionDisc({ className }: { className?: string }) {
  const reduced = useReducedMotion() === true
  return (
    <motion.span className={cn("flex h-9 w-9 items-center justify-center rounded-full bg-primary", className)} initial={{ scale: reduced ? 1 : 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={transitionOf(GORA_DURATION.base)} data-completion>
      <CompletionCheck />
    </motion.span>
  )
}

/** Placeholder rows while a check is running. */
export function SkeletonRows({ rows = 4, className }: { rows?: number; className?: string }) {
  return (
    <ul className={cn("flex flex-col gap-2", className)} aria-hidden data-testid="skeleton-rows">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="flex items-center gap-2">
          <span className="gora-skeleton h-4 w-4 shrink-0 rounded-full" />
          <span className="gora-skeleton h-3 rounded" style={{ width: `${88 - ((i * 17) % 38)}%` }} />
        </li>
      ))}
    </ul>
  )
}
