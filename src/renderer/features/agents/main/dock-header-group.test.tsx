// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../../components/ui/tooltip"
import { DockHeaderGroup, NarrowSideSwitch, runningTasksLabel, type DockHeaderGroupProps } from "./dock-header-group"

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

const COUNTS = { running: 1, needsInput: 0, waiting: 0, failed: 0, finished: 10 }
const NONE = { running: 0, needsInput: 0, waiting: 0, failed: 0, finished: 0 }

function props(over: Partial<DockHeaderGroupProps> = {}): DockHeaderGroupProps {
  return {
    tasks: COUNTS,
    tasksOpen: false,
    rightOpen: false,
    onToggleTasks: vi.fn(),
    onToggleRight: vi.fn(),
    hotkeys: { tasks: "⌘⌥4", right: "⌘⇧\\" },
    ...over,
  }
}

const button = (name: string) =>
  Array.from(document.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === name || b.textContent === name) as
    | HTMLButtonElement
    | undefined

const PILL = "Фоновые задачи: 1 выполняется, 10 готово"

it("reads [one indicator] | [Правая панель] with the dock shut; no diff chip, no bottom-panel toggle", async () => {
  const p = props()
  await render(<DockHeaderGroup {...p} />)
  const group = document.querySelector("[data-dock-header-group]")!
  const order = Array.from(group.children).map((el) =>
    el.hasAttribute("data-tasks-pill") ? "pill" : el.hasAttribute("data-header-divider") ? "|" : el.getAttribute("aria-label")?.split(":")[0],
  )
  expect(order).toEqual(["pill", "|", "Правая панель"])
  expect(group.textContent).not.toContain("+")
  expect(button("Нижняя панель")).toBeUndefined()
  expect(group.querySelectorAll("[data-gora-icon=Activity]")).toHaveLength(0)
  button(PILL)!.click()
  expect(p.onToggleTasks).toHaveBeenCalledOnce()
  button("Правая панель")!.click()
  expect(p.onToggleRight).toHaveBeenCalledOnce()
})

it("the indicator is one glyph and one number: the most urgent, not every count", async () => {
  await render(<DockHeaderGroup {...props({ tasks: { running: 2, needsInput: 1, waiting: 0, failed: 3, finished: 4 } })} />)
  const pill = document.querySelector("[data-tasks-pill]")!
  expect(pill.querySelectorAll("[data-pill-count]")).toHaveLength(1)
  expect(pill.querySelector("[data-pill-count]")!.getAttribute("data-pill-count")).toBe("needsInput")
  expect(pill.textContent).toBe("1")
})

it("with the dock open the counters live on its tabs: the header shows no indicator at all", async () => {
  await render(<DockHeaderGroup {...props({ rightOpen: true, tasksOpen: true })} />)
  const group = document.querySelector("[data-dock-header-group]")!
  expect(group.querySelector("[data-tasks-pill]")).toBeNull()
  expect(group.querySelector("[data-header-divider]")).toBeNull()
  expect(button("Правая панель")!.getAttribute("aria-pressed")).toBe("true")
})

it("finished tasks alone are not an indicator; nothing running hides the pill and then the divider", async () => {
  await render(<DockHeaderGroup {...props({ tasks: { ...NONE, finished: 10 } })} />)
  const group = document.querySelector("[data-dock-header-group]")!
  expect(group.querySelector("[data-tasks-pill]")).toBeNull()
  expect(group.querySelector("[data-header-divider]")).toBeNull()
  expect(button("Правая панель")).toBeDefined()
  await render(<DockHeaderGroup {...props({ tasks: null })} />)
  expect(document.querySelector("[data-tasks-pill]")).toBeNull()
})

it("the panel toggle is pressed while the dock is on screen, names its key, and shows a dot for news in a hidden dock", async () => {
  await render(<DockHeaderGroup {...props({ rightOpen: true, tasks: NONE })} />)
  expect(button("Правая панель")!.getAttribute("aria-pressed")).toBe("true")
  await act(async () => button("Правая панель")!.focus())
  const tip = document.querySelector("[data-tooltip]")?.textContent ?? ""
  expect(tip).toContain("Правая панель")
  expect(document.querySelector("[data-tooltip] kbd")?.textContent).toContain("\\")
  await render(<DockHeaderGroup {...props({ rightOpen: false, rightAttention: true, tasks: NONE })} />)
  const toggle = button("Правая панель: есть новое")!
  expect(toggle.getAttribute("aria-pressed")).toBe("false")
  expect(toggle.querySelector("[data-attention-dot]")).not.toBeNull()
  await render(<DockHeaderGroup {...props({ rightOpen: true, rightAttention: true, tasks: NONE })} />)
  expect(document.querySelector("[data-attention-dot]")).toBeNull()
})

it("the dot waits while the indicator already says something is going on", async () => {
  await render(<DockHeaderGroup {...props({ rightAttention: true })} />)
  expect(document.querySelector("[data-tasks-pill]")).not.toBeNull()
  expect(document.querySelector("[data-attention-dot]")).toBeNull()
})

it("runningTasksLabel follows Russian plural forms", () => {
  expect(runningTasksLabel(1)).toBe("1 фоновая")
  expect(runningTasksLabel(3)).toBe("3 фоновые")
  expect(runningTasksLabel(5)).toBe("5 фоновых")
  expect(runningTasksLabel(21)).toBe("21 фоновая")
})

it("NarrowSideSwitch picks «Чат» or «Панель»", async () => {
  const onSide = vi.fn()
  await render(<NarrowSideSwitch side="chat" onSide={onSide} />)
  const chat = button("Чат")!
  const dock = button("Панель")!
  expect(chat.getAttribute("aria-checked")).toBe("true")
  dock.click()
  expect(onSide).toHaveBeenCalledWith("dock")
})
