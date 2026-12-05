// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../components/ui/tooltip"
import { DockHeaderActions } from "./dock-tab-strip"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let root: Root | null = null
beforeEach(() => {
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = NoopResizeObserver
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  vi.restoreAllMocks()
})

async function render(node: React.ReactNode) {
  root ??= createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<TooltipProvider>{node}</TooltipProvider>))
}

it("the actions are ⤢ «Развернуть» and ✕ «Скрыть», ⤢ turns into «Вернуть» when maximized", async () => {
  const onToggleMaximize = vi.fn()
  const onClose = vi.fn()
  await render(<DockHeaderActions maximized={false} onToggleMaximize={onToggleMaximize} onClose={onClose} />)
  const max = document.querySelector<HTMLElement>("[aria-label='Развернуть']")!
  const close = document.querySelector<HTMLElement>("[aria-label='Скрыть']")!
  await act(async () => void max.click())
  await act(async () => void close.click())
  expect(onToggleMaximize).toHaveBeenCalledTimes(1)
  expect(onClose).toHaveBeenCalledTimes(1)

  await render(<DockHeaderActions maximized onToggleMaximize={onToggleMaximize} onClose={onClose} />)
  expect(document.querySelector("[aria-label='Вернуть']")?.getAttribute("aria-pressed")).toBe("true")
})
