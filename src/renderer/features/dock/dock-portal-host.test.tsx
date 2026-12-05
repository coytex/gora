// @vitest-environment jsdom
import React, { act, useEffect } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  canFit,
  DockOverlayLayer,
  DockOverlaySlot,
  DockPortalHost,
  DockPortalSlot,
  DockPortalSource,
  getDockPortalNode,
  MIN_FIT_WIDTH,
  releaseDockPortalNode,
} from "./dock-portal-host"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// jsdom has no layout: a ResizeObserver whose callbacks the test fires by hand
type Entry = { contentRect: { width: number; height: number } }
const observers = new Set<{ cb: (entries: Entry[]) => void; targets: Element[] }>()
class FakeResizeObserver {
  record: { cb: (entries: Entry[]) => void; targets: Element[] }
  constructor(cb: (entries: Entry[]) => void) {
    this.record = { cb, targets: [] }
    observers.add(this.record)
  }
  observe(el: Element) {
    this.record.targets.push(el)
  }
  unobserve() {}
  disconnect() {
    observers.delete(this.record)
  }
}
function resize(el: Element, width: number, height: number) {
  for (const o of observers) if (o.targets.includes(el)) o.cb([{ contentRect: { width, height } }])
}

let root: Root | null = null
beforeEach(() => {
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  observers.clear()
  document.body.innerHTML = ""
})

async function render(node: React.ReactNode) {
  root ??= createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(node))
}

it("fit() is allowed only for a width above 50 px", () => {
  expect(MIN_FIT_WIDTH).toBe(50)
  expect(canFit(0)).toBe(false)
  expect(canFit(50)).toBe(false)
  expect(canFit(51)).toBe(true)
  expect(canFit(440)).toBe(true)
})

it("hidden content stays mounted, invisible, out of the flow, at its last non-zero size", async () => {
  let mounts = 0
  function Heavy() {
    useEffect(() => void (mounts += 1), [])
    return <div data-testid="heavy">xterm</div>
  }
  await render(
    <DockPortalHost shown>
      <Heavy />
    </DockPortalHost>,
  )
  const host = document.querySelector<HTMLElement>("[data-dock-portal-host]")!
  await act(async () => resize(host, 420, 260))
  // the observer reports 0 while an ancestor is hidden: that is never remembered
  await act(async () => resize(host, 0, 0))

  await render(
    <DockPortalHost shown={false}>
      <Heavy />
    </DockPortalHost>,
  )
  const hidden = document.querySelector<HTMLElement>("[data-dock-portal-host]")!
  expect(hidden).toBe(host)
  expect(mounts).toBe(1)
  expect(hidden.querySelector("[data-testid=heavy]")).toBeTruthy()
  expect(hidden.className).toContain("invisible")
  expect(hidden.className).toContain("absolute")
  expect(hidden.className).not.toContain("hidden ")
  expect(hidden.style.width).toBe("420px")
  expect(hidden.style.height).toBe("260px")
  expect(hidden.hasAttribute("inert")).toBe(true)
  expect(hidden.getAttribute("aria-hidden")).toBe("true")

  await render(
    <DockPortalHost shown>
      <Heavy />
    </DockPortalHost>,
  )
  expect(host.style.width).toBe("")
  expect(host.hasAttribute("inert")).toBe(false)
  expect(mounts).toBe(1)
})

it("reports every non-zero size to onSize, and no zero size", async () => {
  const onSize = vi.fn()
  await render(
    <DockPortalHost shown onSize={onSize}>
      <div />
    </DockPortalHost>,
  )
  const host = document.querySelector<HTMLElement>("[data-dock-portal-host]")!
  await act(async () => resize(host, 0, 300))
  await act(async () => resize(host, 440.4, 300))
  expect(onSize).toHaveBeenCalledTimes(1)
  expect(onSize).toHaveBeenCalledWith({ width: 440, height: 300 })
})

it("a reverse portal keeps one instance when its slot moves to the other half", async () => {
  const id = "test-terminal"
  let mounts = 0
  let unmounts = 0
  function Term() {
    useEffect(() => {
      mounts += 1
      return () => void (unmounts += 1)
    }, [])
    return <div data-testid="term">term</div>
  }
  const tree = (where: "a" | "b") => (
    <>
      <DockPortalSource id={id}>
        <Term />
      </DockPortalSource>
      <div data-testid="half-a">{where === "a" && <DockPortalSlot id={id} />}</div>
      <div data-testid="half-b">{where === "b" && <DockPortalSlot id={id} />}</div>
    </>
  )
  await render(tree("a"))
  const node = getDockPortalNode(id)
  const termEl = document.querySelector("[data-testid=term]")
  expect(document.querySelector("[data-testid=half-a]")!.contains(node)).toBe(true)

  await render(tree("b"))
  expect(document.querySelector("[data-testid=half-a]")!.contains(node)).toBe(false)
  expect(document.querySelector("[data-testid=half-b]")!.contains(node)).toBe(true)
  expect(document.querySelector("[data-testid=term]")).toBe(termEl)
  expect(mounts).toBe(1)
  expect(unmounts).toBe(0)

  await render(tree("a"))
  expect(mounts).toBe(1)
  releaseDockPortalNode(id)
})

it("an overlay portal never reparents the node (a webview would reload): it lays the node over the shown slot", async () => {
  const id = "test-preview"
  const tree = (where: "a" | "b" | null, shown = true) => (
    <div data-testid="row" style={{ position: "relative" }}>
      <DockPortalSource id={id}>
        <div data-testid="webview">webview</div>
      </DockPortalSource>
      <div data-testid="half-a">{where === "a" && <DockOverlaySlot id={id} shown={shown} />}</div>
      <div data-testid="half-b">{where === "b" && <DockOverlaySlot id={id} shown={shown} />}</div>
      <DockOverlayLayer id={id} />
    </div>
  )
  // jsdom has no layout: give the slots and the layer boxes
  const box = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect
  const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.dataset.dockOverlayLayer !== undefined) return box(100, 50, 1000, 800)
    if (this.parentElement?.dataset.testid === "half-a") return box(700, 50, 400, 500)
    if (this.parentElement?.dataset.testid === "half-b") return box(700, 550, 400, 300)
    return box(0, 0, 0, 0)
  })

  await render(tree("a"))
  const node = getDockPortalNode(id)
  const layer = document.querySelector("[data-dock-overlay-layer]")!
  const webview = document.querySelector("[data-testid=webview]")
  expect(node.parentElement).toBe(layer)
  expect(node.style.visibility).toBe("visible")
  expect([node.style.left, node.style.top, node.style.width, node.style.height]).toEqual(["600px", "0px", "400px", "500px"])

  // «Открыть в нижней половине»: the slot moves, the node stays in the layer
  await render(tree("b"))
  expect(node.parentElement).toBe(layer)
  expect(document.querySelector("[data-testid=webview]")).toBe(webview)
  expect([node.style.top, node.style.height]).toEqual(["500px", "300px"])

  // Another tab is active: hidden at its last box, not removed and not zero-sized
  await render(tree("b", false))
  expect(node.style.visibility).toBe("hidden")
  expect(node.hasAttribute("inert")).toBe(true)
  expect(node.style.height).toBe("300px")

  await render(tree(null))
  expect(node.parentElement).toBe(layer)
  expect(node.style.visibility).toBe("hidden")
  spy.mockRestore()
  releaseDockPortalNode(id)
})
