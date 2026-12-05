import { useSyncExternalStore } from "react"

/**
 * Whether the project-orchestrator event subscription is delivering (`useProjectOrchestratorEvents`).
 * While it is, the task and run lists refresh on its events and do not poll; when it is down they fall
 * back to a slow poll so a missed event cannot leave a list stale for good.
 */
let live = false
const listeners = new Set<() => void>()

export function setOrchestratorEventsLive(next: boolean): void {
  if (live === next) return
  live = next
  for (const listener of [...listeners]) listener()
}

export function isOrchestratorEventsLive(): boolean {
  return live
}

export function useOrchestratorEventsLive(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    isOrchestratorEventsLive,
    () => false,
  )
}

/** How often a list polls while the events are down (nothing while the window is hidden: focusManager). */
export const FALLBACK_POLL_MS = 10_000

/** `refetchInterval` for a list that follows the events: off while they arrive, slow while they do not. */
export function eventDrivenInterval(eventsLive: boolean, wanted = true): number | false {
  return wanted && !eventsLive ? FALLBACK_POLL_MS : false
}
