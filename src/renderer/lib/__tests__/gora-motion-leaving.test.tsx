// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AnimatePresence } from "motion/react"
import { LEAVING_HIDE_MS, LeavingGuard, StepTransition } from "../gora-motion"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement | null = null
afterEach(() => {
  host?.remove()
  host = null
  vi.useRealTimers()
})

describe("a leaving step never blocks the new one", () => {
  it("the present step is clickable and not hidden", async () => {
    host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(<StepTransition stepKey="a"><button data-a>A</button></StepTransition>))
    const guard = host.querySelector("[data-a]")!.parentElement!
    expect(guard.hasAttribute("inert")).toBe(false)
    expect(guard.getAttribute("data-step-leaving")).toBeNull()
    expect(guard.style.pointerEvents).toBe("")
    await act(async () => root.unmount())
  })

  it("a leaving step is inert at once and hidden if its exit never finishes", async () => {
    vi.useFakeTimers()
    host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    // A child whose exit never completes: AnimatePresence keeps it mounted with isPresent=false.
    const render = (show: boolean) => root.render(<AnimatePresence>{show ? <Stuck key="s" /> : null}</AnimatePresence>)
    await act(async () => render(true))
    await act(async () => render(false))
    const guard = host.querySelector("[data-stuck]")!.parentElement!
    expect(guard.hasAttribute("inert")).toBe(true)
    expect(guard.getAttribute("data-step-leaving")).toBe("true")
    expect(guard.style.pointerEvents).toBe("none")
    expect(guard.style.visibility).toBe("")
    await act(async () => { vi.advanceTimersByTime(LEAVING_HIDE_MS + 10) })
    expect(guard.style.visibility).toBe("hidden")
    await act(async () => root.unmount())
  })
})

import { motion } from "motion/react"
function Stuck() {
  // An exit to a value it never reaches in time keeps the element in AnimatePresence.
  return (
    <motion.div exit={{ opacity: 0, transition: { duration: 1000 } }}>
      <LeavingGuard><button data-stuck>old</button></LeavingGuard>
    </motion.div>
  )
}
