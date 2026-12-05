import type { CSSProperties, ReactNode } from "react"
import { motion, useReducedMotion } from "motion/react"
import { ArrowLeft } from "../../icons/gora"
import { Logo } from "../../components/ui/logo"
import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"
import { BreathingDisc, GORA_DURATION, StepTransition, transitionOf, type StepDirection } from "../../lib/gora-motion"

/** Progress dots: one per screen of the path, the current one filled. */
export function ProgressDots({ index, total }: { index: number; total: number }) {
  const t = useT()
  const reduced = useReducedMotion() === true
  return (
    <div role="img" aria-label={t("onboarding.progress", { n: index + 1, total })} className="flex items-center justify-center gap-1.5">
      {Array.from({ length: total }, (_, i) => (
        // The current dot stretches into a pill while the one it leaves shrinks back: the same eased width tween on every dot.
        <motion.span
          key={i}
          className={cn("h-1.5 rounded-full transition-colors", i === index ? "bg-primary" : i < index ? "bg-primary/40" : "bg-hairline-strong")}
          initial={false}
          animate={{ width: i === index ? 16 : 6 }}
          transition={reduced ? { duration: 0 } : transitionOf(GORA_DURATION.base)}
          data-dot={i === index ? "current" : "other"}
        />
      ))}
    </div>
  )
}

/** One column, one action per screen, «←» on the left, progress dots (design section 6). */
export function WizardFrame({ index, total, onBack, children, wide, stepKey, direction = 1, busy }: { index: number; total: number; onBack?: (() => void) | null; children: ReactNode; wide?: boolean; stepKey?: string; direction?: StepDirection; busy?: boolean }) {
  const t = useT()
  return (
    <div className="h-screen w-screen overflow-y-auto bg-background text-foreground" data-onboarding-wizard data-gora-motion>
      <div className="fixed left-0 right-0 top-0 z-10 h-10" style={{ WebkitAppRegion: "drag" } as CSSProperties} />
      <div className={cn("mx-auto flex min-h-full w-full flex-col px-4 pb-10 pt-14", "transition-[max-width] duration-300 ease-out", wide ? "max-w-[560px]" : "max-w-[440px]")}>
        <div className="relative flex h-7 items-center justify-center">
          {onBack && (
            <button type="button" aria-label={t("onboarding.back")} title={t("onboarding.back")} onClick={onBack} className="absolute left-0 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground">
              <ArrowLeft className="h-4 w-4" />
            </button>
          )}
          <ProgressDots index={index} total={total} />
        </div>
        <div className="flex flex-1 flex-col justify-center py-8">
          <div className="mb-5 flex justify-center">
            <BreathingDisc active={busy}><Logo className="h-4 w-4" fill="white" /></BreathingDisc>
          </div>
          {stepKey ? <StepTransition stepKey={stepKey} direction={direction}>{children}</StepTransition> : children}
        </div>
      </div>
    </div>
  )
}

export function WizardTitle({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="mb-5 space-y-1 text-center">
      <h1 className="text-lead font-semibold">{title}</h1>
      {hint && <p className="text-body text-muted-foreground">{hint}</p>}
    </div>
  )
}

export interface ChoiceOption<T extends string> { value: T; label: string; hint: string; icon: ReactNode; badge?: string }

/** A radio group of cards: the whole card is the target, the choice is the selected card. */
export function ChoiceList<T extends string>({ label, options, value, onChange }: { label: string; options: ChoiceOption<T>[]; value: T | null; onChange: (value: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="space-y-2">
      {options.map((option) => {
        const on = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            data-choice={option.value}
            onClick={() => onChange(option.value)}
            className={cn("flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors", on ? "border-primary bg-primary/5" : "border-hairline hover:bg-accent")}
          >
            <span className={cn("mt-0.5 shrink-0", on ? "text-primary" : "text-muted-foreground")}>{option.icon}</span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2 text-body font-medium">
                {option.label}
                {option.badge && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-meta font-normal text-primary">{option.badge}</span>}
              </span>
              <span className="mt-0.5 block text-meta text-muted-foreground">{option.hint}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
