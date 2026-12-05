// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WindowControls } from "./window-chrome"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("../../lib/i18n", () => ({ useT: () => (key: string) => key }))

let root: Root
let host: HTMLDivElement
const api = {
  windowClose: vi.fn(),
  windowMinimize: vi.fn(),
  windowMaximize: vi.fn(),
  windowToggleFullscreen: vi.fn(),
  onFocusChange: vi.fn((_cb: (focused: boolean) => void) => () => {}),
}
beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockClear())
  ;(window as unknown as { desktopApi: typeof api }).desktopApi = api
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const mount = () => act(async () => root.render(<WindowControls />))
const button = (name: string) => host.querySelector(`[data-window-${name}]`) as HTMLButtonElement

describe("WindowControls", () => {
  it("draws three real buttons with their own labels, no native tooltip", async () => {
    await mount()
    const buttons = Array.from(host.querySelectorAll("[data-window-controls] button"))
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["shell.windowControls.close", "shell.windowControls.minimize", "shell.windowControls.fullscreen"])
    expect(buttons.every((b) => b.getAttribute("title") === null)).toBe(true)
  })

  it("is wired to the window: close, minimize, fullscreen; Alt + green zooms", async () => {
    await mount()
    await act(async () => button("close").click())
    expect(api.windowClose).toHaveBeenCalledTimes(1)
    await act(async () => button("minimize").click())
    expect(api.windowMinimize).toHaveBeenCalledTimes(1)
    await act(async () => button("fullscreen").click())
    expect(api.windowToggleFullscreen).toHaveBeenCalledTimes(1)
    expect(api.windowMaximize).not.toHaveBeenCalled()
    await act(async () => void button("fullscreen").dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true })))
    expect(api.windowMaximize).toHaveBeenCalledTimes(1)
    expect(api.windowToggleFullscreen).toHaveBeenCalledTimes(1)
  })

  it("follows the window focus: coloured while focused, grey when not", async () => {
    await mount()
    const group = () => host.querySelector("[data-window-controls]")!
    const emit = api.onFocusChange.mock.calls[0][0]
    await act(async () => emit(true))
    expect(group().hasAttribute("data-focused")).toBe(true)
    await act(async () => emit(false))
    expect(group().hasAttribute("data-focused")).toBe(false)
  })
})

describe("WindowControls placement", () => {
  it("sits in a bar of its own that drags the window and maximizes on a double click", async () => {
    await mount()
    const bar = host.querySelector(".gora-window-bar") as HTMLElement
    expect(bar).not.toBeNull()
    expect(bar.querySelector("[data-window-controls]")).not.toBeNull()
    await act(async () => void bar.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })))
    expect(api.windowMaximize).toHaveBeenCalledTimes(1)
  })
})
