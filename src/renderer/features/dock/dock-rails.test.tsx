// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../components/ui/tooltip"
import { PanelLeft } from "../../icons/gora"
import { DOCK_RAIL_WIDTH, DockRail } from "./dock-rails"
import { PEEK_MAX_WIDTH, PEEK_MIN_WIDTH, peekWidth } from "./dock-peek"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function render(node: React.ReactNode) {
  root ??= createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<TooltipProvider>{node}</TooltipProvider>))
}

const GROUPS = [
  { index: 0, tabs: [{ id: "tasks", label: "Фоновые задачи", icon: PanelLeft, dot: true }, { id: "terminal", label: "Терминал", count: 120 }] },
  { index: 2, tabs: [{ id: "plan", label: "План" }] },
]

it("draws a 36 px strip with one button per tab, a pin per folded group, the dot and a capped count", async () => {
  await render(<DockRail side="right" groups={GROUPS} peekTab={null} onPeek={() => {}} onPin={() => {}} />)
  const rail = document.querySelector<HTMLElement>("[data-dock-rail=right]")!
  expect(rail.style.width).toBe(`${DOCK_RAIL_WIDTH}px`)
  expect(DOCK_RAIL_WIDTH).toBe(36)
  expect(Array.from(rail.querySelectorAll("[data-dock-rail-tab]")).map((b) => b.getAttribute("aria-label"))).toEqual(["Фоновые задачи", "Терминал", "План"])
  expect(rail.querySelectorAll("[data-dock-rail-pin]")).toHaveLength(2)
  // The unfold button says «Развернуть» (it was «Закрепить»); the attribute is the old one
  expect(Array.from(rail.querySelectorAll("[data-dock-rail-pin]")).map((b) => b.getAttribute("aria-label"))).toEqual(["Развернуть", "Развернуть"])
  expect(rail.querySelector('[data-dock-rail-tab="tasks"] [aria-label="Есть новое"]')).not.toBeNull()
  expect(rail.querySelector('[data-dock-rail-tab="terminal"]')!.textContent).toContain("99+")
  expect(rail.className).toContain("border-l")
})

it("a left rail has its rule on the right edge", async () => {
  await render(<DockRail side="left" groups={GROUPS} peekTab={null} onPeek={() => {}} onPin={() => {}} />)
  expect(document.querySelector("[data-dock-rail=left]")!.className).toContain("border-r")
})

it("a click peeks the tab with the button as trigger; the peeked icon is pressed; the pin gives the entry's index", async () => {
  const onPeek = vi.fn()
  const onPin = vi.fn()
  await render(<DockRail side="right" groups={GROUPS} peekTab="terminal" onPeek={onPeek} onPin={onPin} />)
  const terminal = document.querySelector<HTMLElement>('[data-dock-rail-tab="terminal"]')!
  expect(terminal.getAttribute("aria-pressed")).toBe("true")
  expect(document.querySelector('[data-dock-rail-tab="tasks"]')!.getAttribute("aria-pressed")).toBe("false")
  await act(async () => void document.querySelector<HTMLElement>('[data-dock-rail-tab="plan"]')!.click())
  expect(onPeek).toHaveBeenCalledWith("plan", expect.any(HTMLElement))
  await act(async () => void document.querySelector<HTMLElement>('[data-dock-rail-pin="2"]')!.click())
  expect(onPin).toHaveBeenCalledWith(2)
})

it("renders nothing without folded groups", async () => {
  await render(<DockRail side="right" groups={[]} peekTab={null} onPeek={() => {}} onPin={() => {}} />)
  expect(document.querySelector("[data-dock-rail]")).toBeNull()
})

it("peekWidth follows the dock's width within 420 and 720 px and never takes more than 70% of the row", () => {
  expect(peekWidth(300, 2000)).toBe(PEEK_MIN_WIDTH)
  expect(peekWidth(560, 2000)).toBe(560)
  expect(peekWidth(900, 2000)).toBe(PEEK_MAX_WIDTH)
  expect(peekWidth(560, 600)).toBe(420)
  expect(peekWidth(560, 200)).toBe(240)
})
