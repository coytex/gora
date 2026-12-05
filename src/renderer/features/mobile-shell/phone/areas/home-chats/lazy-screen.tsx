import type React from "react"
import { Component, Suspense, lazy, type ComponentType, type ReactNode } from "react"

/** A screen that failed to load or crashed leaves its place empty instead of taking the whole app with it. */
class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: unknown) { console.error("[phone] screen failed", error) }
  render() { return this.state.failed ? null : this.props.children }
}

/**
 * The screens load on first use: the registration file stays light (the shell imports every area at start), and the screen's
 * own data layer is not pulled in before it is shown.
 */
export function lazyScreen<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  const Lazy = lazy(async () => ({ default: await load() }))
  return function LazyScreen(props: P) {
    return <Boundary><Suspense fallback={<div className="gora-phone-tab" />}><Lazy {...(props as P & React.JSX.IntrinsicAttributes)} /></Suspense></Boundary>
  }
}
