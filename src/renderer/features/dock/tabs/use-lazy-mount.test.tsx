// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PREVIEW_UNLOAD_MS, useEverTrue, useLazyMount } from "./use-lazy-mount"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null

beforeEach(() => vi.useFakeTimers())
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  vi.useRealTimers()
})

let mountedLog: string[] = []

function Heavy() {
  React.useEffect(() => {
    mountedLog.push("mount")
  }, [])
  return <span id="heavy" />
}

function Probe({ visible, onUnload }: { visible: boolean; onUnload?: () => void }) {
  const mounted = useLazyMount(visible, PREVIEW_UNLOAD_MS, onUnload)
  return <div data-testid="probe">{mounted ? <Heavy /> : null}</div>
}

async function render(visible: boolean, onUnload?: () => void) {
  root ??= createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<Probe visible={visible} onUnload={onUnload} />))
}
const heavy = () => document.getElementById("heavy")

describe("useLazyMount", () => {
  beforeEach(() => {
    mountedLog = []
  })

  it("does not mount while the tab has never been shown", async () => {
    await render(false)
    expect(heavy()).toBeNull()
  })

  it("mounts on the first show", async () => {
    await render(false)
    await render(true)
    expect(heavy()).not.toBeNull()
  })

  it("keeps the content while hidden for less than ten minutes", async () => {
    await render(true)
    await render(false)
    await act(async () => void vi.advanceTimersByTime(PREVIEW_UNLOAD_MS - 1000))
    expect(heavy()).not.toBeNull()
  })

  it("unloads after ten minutes hidden, and calls onUnload while the content is still there", async () => {
    let presentAtUnload: boolean | null = null
    const onUnload = vi.fn(() => {
      presentAtUnload = heavy() !== null
    })
    await render(true, onUnload)
    await render(false, onUnload)
    await act(async () => void vi.advanceTimersByTime(PREVIEW_UNLOAD_MS))
    expect(onUnload).toHaveBeenCalledTimes(1)
    expect(presentAtUnload).toBe(true)
    expect(heavy()).toBeNull()
  })

  it("showing the tab again before the timeout cancels the unload", async () => {
    const onUnload = vi.fn()
    await render(true, onUnload)
    await render(false, onUnload)
    await act(async () => void vi.advanceTimersByTime(PREVIEW_UNLOAD_MS - 1000))
    await render(true, onUnload)
    await act(async () => void vi.advanceTimersByTime(PREVIEW_UNLOAD_MS * 2))
    expect(onUnload).not.toHaveBeenCalled()
    expect(heavy()).not.toBeNull()
    expect(mountedLog).toEqual(["mount"])
  })

  it("showing it after an unload mounts it again", async () => {
    await render(true)
    await render(false)
    await act(async () => void vi.advanceTimersByTime(PREVIEW_UNLOAD_MS))
    expect(heavy()).toBeNull()
    await render(true)
    expect(heavy()).not.toBeNull()
  })

  it("the timer restarts after each hiding", async () => {
    await render(true)
    await render(false)
    await act(async () => void vi.advanceTimersByTime(PREVIEW_UNLOAD_MS - 1000))
    await render(true)
    await render(false)
    await act(async () => void vi.advanceTimersByTime(PREVIEW_UNLOAD_MS - 1000))
    expect(heavy()).not.toBeNull()
    await act(async () => void vi.advanceTimersByTime(1000))
    expect(heavy()).toBeNull()
  })
})

function Ever({ value }: { value: boolean }) {
  return <i id="ever">{String(useEverTrue(value))}</i>
}

describe("useEverTrue", () => {
  it("stays true once it was true", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root!.render(<Ever value={false} />))
    expect(document.getElementById("ever")!.textContent).toBe("false")
    await act(async () => root!.render(<Ever value />))
    expect(document.getElementById("ever")!.textContent).toBe("true")
    await act(async () => root!.render(<Ever value={false} />))
    expect(document.getElementById("ever")!.textContent).toBe("true")
  })
})
