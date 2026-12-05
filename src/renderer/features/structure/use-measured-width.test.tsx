// @vitest-environment jsdom
import { act, useState } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { STACK_BELOW, isStacked, useMeasuredWidth } from "./use-measured-width"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let trigger: ((w: number) => void) | null = null
class FakeRO {
  constructor(cb: (e: { contentRect: { width: number } }[]) => void) { trigger = (w) => cb([{ contentRect: { width: w } }]) }
  observe() {}
  disconnect() {}
}

describe("useMeasuredWidth", () => {
  afterEach(() => { trigger = null; vi.unstubAllGlobals() })

  it("measures an element that mounts after an early return and follows resizes", async () => {
    vi.stubGlobal("ResizeObserver", FakeRO)
    let ready: (v: boolean) => void = () => {}
    function Probe() {
      const [ref, width] = useMeasuredWidth<HTMLDivElement>()
      const [on, setOn] = useState(false)
      ready = setOn
      if (!on) return <p>loading</p>
      return <div ref={ref} data-w={width} />
    }
    const host = document.body.appendChild(document.createElement("div"))
    const root = createRoot(host)
    await act(async () => root.render(<Probe />))
    expect(trigger).toBeNull()
    await act(async () => ready(true))
    expect(trigger).not.toBeNull()
    await act(async () => trigger!(1000))
    expect(host.querySelector("div")!.getAttribute("data-w")).toBe("1000")
    await act(async () => root.unmount())
  })

  it("stacks only below the threshold and while unmeasured", () => {
    expect(isStacked(0)).toBe(true)
    expect(isStacked(STACK_BELOW - 1)).toBe(true)
    expect(isStacked(900)).toBe(false)
  })
})
