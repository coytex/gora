/** Lazy stand-in for features/terminal/terminal (web build): xterm loads when a terminal is opened. */
import { Suspense, lazy, type ComponentProps } from "react"
import type { Terminal as RealTerminal } from "@/features/terminal/terminal"

const Real = lazy(() => import("@/features/terminal/terminal").then((module) => ({ default: module.Terminal })))

export function Terminal(props: ComponentProps<typeof RealTerminal>) {
  return (
    <Suspense fallback={<div className="h-full w-full" aria-busy="true" />}>
      <Real {...props} />
    </Suspense>
  )
}
