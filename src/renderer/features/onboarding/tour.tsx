import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { X } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { useT } from "../../lib/i18n"
import { TOUR_STEPS, tourReduce, type OnboardingState, type TourAction } from "../../../shared/onboarding"
import { onboarding as defaultController, type OnboardingController } from "./onboarding-store"
import { placeCoachCard, type Box } from "./tour-position"

/** The first element of the step that is really on screen, or null (the card then sits in the middle). */
export function findTourTarget(selectors: readonly string[], root: ParentNode = document): HTMLElement | null {
  for (const selector of selectors) {
    let found: HTMLElement | null = null
    try { found = root.querySelector<HTMLElement>(selector) } catch { found = null }
    if (!found) continue
    const rect = found.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) return found
  }
  return null
}

const CARD_WIDTH = 300

function sameBox(a: Box | null, b: Box | null): boolean {
  return a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height)
}

/** Screen 6: the offer. It is a card over the real interface, not a screen of its own. */
export function TourOffer({ controller = defaultController }: { controller?: OnboardingController }) {
  const t = useT()
  const show = () => void controller.update({ wizard: "done", tour: { status: "running", index: 0 } })
  const skip = () => void controller.update({ wizard: "done", tour: { status: "skipped", index: 0 } })
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); skip() } }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center bg-black/40 p-5" data-tour-offer>
      <section role="dialog" aria-modal="true" aria-label={t("onboarding.tour.offerTitle")} className="w-full max-w-[340px] rounded-xl border border-hairline bg-background p-5 text-foreground shadow-float">
        <h2 className="text-lead font-semibold">{t("onboarding.tour.offerTitle")}</h2>
        <p className="mt-1 text-body text-muted-foreground">{t("onboarding.tour.offerBody")}</p>
        <div className="mt-4 flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={skip}>{t("onboarding.tour.skip")}</Button>
          <Button type="button" size="sm" autoFocus onClick={show}>{t("onboarding.tour.show")}</Button>
        </div>
      </section>
    </div>
  )
}

/** The coach marks: one card at a time next to the real element, «Пропустить» always there, progress saved at every step. */
export function TourCoach({ state, controller = defaultController }: { state: OnboardingState; controller?: OnboardingController }) {
  const t = useT()
  const total = TOUR_STEPS.length
  const index = Math.min(state.tour.index, total - 1)
  const step = TOUR_STEPS[index]!
  const cardRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<Box | null>(null)
  const [place, setPlace] = useState(() => placeCoachCard(null, { width: window.innerWidth, height: window.innerHeight }, { width: CARD_WIDTH, height: 150 }))

  const act = useCallback((action: TourAction) => {
    const next = tourReduce(state.tour, action, total)
    void controller.update({ tour: next })
    if (next.status === "done" || next.status === "skipped") {
      // The tour ends where work starts: the cursor goes to the input.
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[contenteditable="true"]')?.focus())
    }
  }, [controller, state.tour, total])

  const measure = useCallback(() => {
    const target = findTourTarget(step.selectors)
    const rect = target?.getBoundingClientRect()
    const nextBox = rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null
    setBox((previous) => sameBox(previous, nextBox) ? previous : nextBox)
    const card = cardRef.current
    setPlace(placeCoachCard(nextBox, { width: window.innerWidth, height: window.innerHeight }, { width: CARD_WIDTH, height: card?.offsetHeight ?? 150 }))
  }, [step])

  useLayoutEffect(measure, [measure, index])
  useEffect(() => {
    // Rows mount and the layout moves while the app is still settling: follow it.
    const timer = setInterval(measure, 400)
    window.addEventListener("resize", measure)
    return () => { clearInterval(timer); window.removeEventListener("resize", measure) }
  }, [measure])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); act("skip") }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [act])

  const last = index === total - 1
  return (
    <div className="pointer-events-none fixed inset-0 z-[400]" data-tour-step={step.id}>
      {box && <div aria-hidden="true" className="absolute rounded-lg ring-2 ring-primary transition-all duration-150" style={{ left: box.left - 3, top: box.top - 3, width: box.width + 6, height: box.height + 6 }} />}
      <div ref={cardRef} role="dialog" aria-label={t(`onboarding.tour.${step.id}.title`)} className="pointer-events-auto absolute rounded-xl border border-hairline bg-background p-4 text-foreground shadow-float" style={{ left: place.left, top: place.top, width: CARD_WIDTH }}>
        <div className="flex items-start justify-between gap-2">
          <h2 className="text-body font-semibold">{t(`onboarding.tour.${step.id}.title`)}</h2>
          <button type="button" aria-label={t("onboarding.tour.skipAll")} title={t("onboarding.tour.skipAll")} onClick={() => act("skip")} className="-mr-1 -mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-1 text-meta text-muted-foreground">{t(`onboarding.tour.${step.id}.body`)}</p>
        <div className="mt-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-meta text-muted-foreground" aria-live="polite">{t("onboarding.tour.counter", { n: index + 1, total })}</span>
            <button type="button" onClick={() => act("skip")} className="text-meta text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">{t("onboarding.tour.skip")}</button>
          </div>
          <div className="flex items-center gap-1.5">
            {index > 0 && <Button type="button" variant="ghost" size="sm" onClick={() => act("back")}>{t("onboarding.tour.back")}</Button>}
            <Button type="button" size="sm" autoFocus onClick={() => act(last ? "finish" : "next")}>{t(last ? "onboarding.tour.finish" : "onboarding.tour.next")}</Button>
          </div>
        </div>
      </div>
    </div>
  )
}
