import { focusManager, onlineManager } from "@tanstack/react-query"
import { getRuntimeTarget, isServerTargetBlocked, subscribeRuntimeTarget } from "./runtime-target"

/**
 * Polling stops while nobody can see the result or nothing can answer it.
 *
 * React Query runs a `refetchInterval` tick only while `focusManager.isFocused()` (queries that opt in with
 * `refetchIntervalInBackground` keep going). Its default focus is «the document is visible»; here it is also
 * «the Gora server link is up»: a Mac whose SSH tunnel dropped must not queue a burst of requests behind the
 * stalled stream, and a window in the background must not keep scanning for a screen nobody looks at. When
 * both are true again the `refetchOnWindowFocus` queries refresh once and every interval resumes by itself.
 */
export interface PausingEnvironment {
  isDocumentVisible: () => boolean
  isNavigatorOnline: () => boolean
  isServerLinkUp: () => boolean
  /** Subscribe to any change of the three; returns the unsubscribe. */
  subscribe: (onChange: () => void) => () => void
}

/** No target known yet (the app loads it before rendering) or a local one counts as up. */
export function isServerLinkUp(): boolean {
  const target = getRuntimeTarget()
  return !target || !isServerTargetBlocked(target)
}

function browserEnvironment(): PausingEnvironment {
  return {
    isDocumentVisible: () => typeof document === "undefined" || document.visibilityState !== "hidden",
    isNavigatorOnline: () => typeof navigator === "undefined" || navigator.onLine !== false,
    isServerLinkUp,
    subscribe: (onChange) => {
      const offTarget = subscribeRuntimeTarget(onChange)
      if (typeof window === "undefined") return offTarget
      document.addEventListener("visibilitychange", onChange)
      window.addEventListener("online", onChange)
      window.addEventListener("offline", onChange)
      return () => {
        offTarget()
        document.removeEventListener("visibilitychange", onChange)
        window.removeEventListener("online", onChange)
        window.removeEventListener("offline", onChange)
      }
    },
  }
}

/** Whether polls may run now. */
export function isPollingActive(env: PausingEnvironment = browserEnvironment()): boolean {
  return env.isDocumentVisible() && env.isNavigatorOnline() && env.isServerLinkUp()
}

let installed: (() => void) | null = null

/** Wire the focus and online managers to the environment (once; returns the undo). */
export function installQueryPausing(env: PausingEnvironment = browserEnvironment()): () => void {
  installed?.()
  focusManager.setEventListener((setFocused) => {
    const apply = () => setFocused(env.isDocumentVisible() && env.isServerLinkUp())
    apply()
    return env.subscribe(apply)
  })
  onlineManager.setEventListener((setOnline) => {
    const apply = () => setOnline(env.isNavigatorOnline() && env.isServerLinkUp())
    apply()
    return env.subscribe(apply)
  })
  const undo = () => {
    // Back to React Query's own defaults.
    focusManager.setEventListener((handleFocus) => {
      const listener = () => handleFocus()
      window.addEventListener("visibilitychange", listener, false)
      return () => window.removeEventListener("visibilitychange", listener)
    })
    onlineManager.setEventListener((setOnline) => {
      const on = () => setOnline(true)
      const off = () => setOnline(false)
      window.addEventListener("online", on, false)
      window.addEventListener("offline", off, false)
      return () => {
        window.removeEventListener("online", on)
        window.removeEventListener("offline", off)
      }
    })
    installed = null
  }
  installed = undo
  return undo
}
