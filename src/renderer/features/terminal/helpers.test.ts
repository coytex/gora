// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"

// Rule 15: fit() runs only when the terminal's column is wider than 50 px. xterm and its addons need a canvas;
// here only the guard and the resize handler matter.
const fit = vi.fn()
vi.mock("@xterm/xterm", () => ({ Terminal: class {} }))
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit = fit } }))
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class {} }))
vi.mock("@xterm/addon-serialize", () => ({ SerializeAddon: class {} }))
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }))
vi.mock("./config", () => ({
  TERMINAL_OPTIONS: {},
  TERMINAL_THEME_DARK: {},
  TERMINAL_THEME_LIGHT: {},
  getTerminalTheme: () => ({}),
  RESIZE_DEBOUNCE_MS: 10,
}))

import { FitAddon } from "@xterm/addon-fit"
import type { Terminal } from "@xterm/xterm"
import { canFit, MIN_FIT_WIDTH, setupResizeHandlers } from "./helpers"

function boxed(width: number, height: number): HTMLDivElement {
  const el = document.createElement("div")
  el.getBoundingClientRect = () => ({ width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) })
  document.body.appendChild(el)
  return el
}

afterEach(() => {
  document.body.innerHTML = ""
  fit.mockClear()
  vi.useRealTimers()
})

describe("canFit", () => {
  it("needs an attached container wider than 50 px with some height", () => {
    expect(MIN_FIT_WIDTH).toBe(50)
    expect(canFit(null)).toBe(false)
    expect(canFit(boxed(0, 0))).toBe(false)
    expect(canFit(boxed(50, 300))).toBe(false)
    expect(canFit(boxed(51, 0))).toBe(false)
    expect(canFit(boxed(400, 260))).toBe(true)
    const detached = document.createElement("div")
    detached.getBoundingClientRect = () => ({ width: 400, height: 260 }) as DOMRect
    expect(canFit(detached)).toBe(false)
  })
})

describe("setupResizeHandlers", () => {
  it("does not refit (or report a resize) while the column is hidden", () => {
    vi.useFakeTimers()
    const original = globalThis.ResizeObserver
    globalThis.ResizeObserver = class { observe() {} disconnect() {} } as unknown as typeof ResizeObserver
    let size = { width: 0, height: 0 }
    const container = boxed(0, 0)
    container.getBoundingClientRect = () => ({ ...size }) as DOMRect
    const onResize = vi.fn()
    const xterm = { cols: 80, rows: 24 } as unknown as Terminal
    const cleanup = setupResizeHandlers(container, xterm, new FitAddon(), onResize)

    window.dispatchEvent(new Event("resize"))
    vi.runAllTimers()
    expect(fit).not.toHaveBeenCalled()
    expect(onResize).not.toHaveBeenCalled()

    size = { width: 600, height: 260 }
    window.dispatchEvent(new Event("resize"))
    vi.runAllTimers()
    expect(fit).toHaveBeenCalledTimes(1)
    expect(onResize).toHaveBeenCalledWith(80, 24)

    cleanup()
    globalThis.ResizeObserver = original
  })
})
