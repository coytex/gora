/**
 * Renderer side of the onboarding state: one store per window, filled from the main process
 * (`desktopApi.getOnboarding`) and changed optimistically with the same rule the main process applies
 * (`applyOnboardingPatch`), so a click never waits for the disk. Without the desktop API (a browser) there is
 * no state, and neither the wizard nor the tour is ever shown.
 */
import { useSyncExternalStore } from "react"
import {
  applyOnboardingPatch,
  restartedOnboardingState,
  restartedTour,
  type LocalCheckResult,
  type OnboardingPatch,
  type OnboardingState,
} from "../../../shared/onboarding"

export interface OnboardingApi {
  getOnboarding?: () => Promise<OnboardingState | null>
  updateOnboarding?: (patch: OnboardingPatch) => Promise<OnboardingState | null>
  restartOnboardingWizard?: () => Promise<OnboardingState | null>
  restartOnboardingTour?: () => Promise<OnboardingState | null>
  onboardingLocalCheck?: () => Promise<LocalCheckResult | null>
}

export interface OnboardingSnapshot {
  /** False until the main process answered (only when there is an API to ask). */
  ready: boolean
  state: OnboardingState | null
}

export interface OnboardingController {
  getSnapshot(): OnboardingSnapshot
  subscribe(listener: () => void): () => void
  load(): Promise<void>
  update(patch: OnboardingPatch): Promise<void>
  restartWizard(): Promise<void>
  restartTour(): Promise<void>
  localCheck(): Promise<LocalCheckResult | null>
}

export function createOnboardingController(getApi: () => OnboardingApi | undefined, now: () => number = Date.now): OnboardingController {
  const listeners = new Set<() => void>()
  let snapshot: OnboardingSnapshot = { ready: !getApi()?.getOnboarding, state: null }
  let loading: Promise<void> | null = null
  const publish = (next: OnboardingSnapshot) => { snapshot = next; for (const listener of [...listeners]) listener() }
  const set = (state: OnboardingState | null) => publish({ ready: true, state })

  async function call<T>(fn: ((api: OnboardingApi) => Promise<T> | undefined) | undefined): Promise<T | undefined> {
    const api = getApi()
    if (!api || !fn) return undefined
    try { return await fn(api) } catch (error) { console.error("[onboarding]", error); return undefined }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    load() {
      if (snapshot.ready) return Promise.resolve()
      loading ??= (async () => {
        const state = await call((api) => api.getOnboarding?.())
        set(state ?? null)
      })()
      return loading
    },
    async update(patch) {
      if (snapshot.state) set(applyOnboardingPatch(snapshot.state, patch, now()))
      const saved = await call((api) => api.updateOnboarding?.(patch))
      if (saved) set(saved)
    },
    async restartWizard() {
      if (snapshot.state) set(restartedOnboardingState(snapshot.state))
      const saved = await call((api) => api.restartOnboardingWizard?.())
      if (saved) set(saved)
    },
    async restartTour() {
      if (snapshot.state) set(restartedTour(snapshot.state))
      const saved = await call((api) => api.restartOnboardingTour?.())
      if (saved) set(saved)
    },
    async localCheck() {
      return (await call((api) => api.onboardingLocalCheck?.())) ?? null
    },
  }
}

export const onboarding: OnboardingController = createOnboardingController(() => (typeof window === "undefined" ? undefined : (window as unknown as { desktopApi?: OnboardingApi }).desktopApi))

/** The onboarding state of this window; the first call starts loading it. */
export function useOnboarding(controller: OnboardingController = onboarding): OnboardingSnapshot {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
  if (!snapshot.ready) void controller.load()
  return snapshot
}
