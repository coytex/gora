import { lazy, Suspense } from "react"
import { effectiveStep, isEarlyStep, shouldShowTour, shouldShowTourOffer, shouldShowWizard, type OnboardingState, type RuntimeKind } from "../../../shared/onboarding"
import { onboarding, useOnboarding, type OnboardingSnapshot } from "./onboarding-store"
import { TourCoach, TourOffer } from "./tour"

export { useOnboarding, onboarding as onboardingController }

const FirstRunWizard = lazy(() => import("./first-run-wizard").then((module) => ({ default: module.FirstRunWizard })))

export type ShellDecision = "loading" | "wizard" | "app"

/**
 * What the window shows before the app: nothing while the state loads, the wizard for screens 1 to 4 and the local
 * check, otherwise the app (the AI screen and the tour offer are drawn by the app around the real interface).
 * Without a state (a browser, no desktop API) the app is always shown.
 */
export function decideOnboardingShell(snapshot: OnboardingSnapshot, runtime: RuntimeKind): ShellDecision {
  if (!snapshot.ready) return "loading"
  if (!shouldShowWizard(snapshot.state)) return "app"
  return isEarlyStep(effectiveStep(snapshot.state!, runtime)) ? "wizard" : "app"
}

/** True while the wizard is on screen 5 (connect AI): the app shows its providers page in wizard mode. */
export function wizardOwnsAiScreen(snapshot: OnboardingSnapshot, runtime: RuntimeKind): boolean {
  return snapshot.ready && shouldShowWizard(snapshot.state) && effectiveStep(snapshot.state!, runtime) === "ai"
}

export function OnboardingWizard({ state, runtime }: { state: OnboardingState; runtime: RuntimeKind }) {
  return (
    <Suspense fallback={<div className="h-screen w-screen bg-background" />}>
      <FirstRunWizard state={state} runtime={runtime} />
    </Suspense>
  )
}

/** The tour offer (screen 6) and the coach marks, over the real interface. */
export function OnboardingOverlays() {
  const { state } = useOnboarding()
  if (shouldShowTourOffer(state)) return <TourOffer />
  if (state && shouldShowTour(state)) return <TourCoach state={state} />
  return null
}
