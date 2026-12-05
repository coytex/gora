// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest"
import { classifyViewport, getViewportClass, isElectronApp, isPhoneShell, refreshViewportClass } from "./viewport"

const setWidth = (width: number) => { Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true }) }
afterEach(() => { setWidth(1024); refreshViewportClass() })

describe("viewport classes", () => {
  it("draws the three layouts at 768 and 1024", () => {
    expect(classifyViewport(390)).toBe("phone")
    expect(classifyViewport(767)).toBe("phone")
    expect(classifyViewport(768)).toBe("tablet")
    expect(classifyViewport(844, false, true)).toBe("phone")
    expect(classifyViewport(844, true, true)).toBe("tablet")
    expect(classifyViewport(1023)).toBe("tablet")
    expect(classifyViewport(1024)).toBe("desktop")
    expect(classifyViewport(1440)).toBe("desktop")
  })

  it("writes the class to <html data-viewport> and follows the window", () => {
    setWidth(390); refreshViewportClass()
    expect(document.documentElement.dataset.viewport).toBe("phone")
    expect(getViewportClass()).toBe("phone")
    setWidth(900); refreshViewportClass()
    expect(document.documentElement.dataset.viewport).toBe("tablet")
    setWidth(1200); refreshViewportClass()
    expect(document.documentElement.dataset.viewport).toBe("desktop")
  })

  it("a keyboard shrinks the phone page and is cleared on a desktop window", () => {
    const listeners: Record<string, (() => void)[]> = {}
    Object.defineProperty(window, "visualViewport", { configurable: true, value: { height: 400, offsetTop: 0, addEventListener: (type: string, fn: () => void) => { (listeners[type] ??= []).push(fn) } } })
    setWidth(390); Object.defineProperty(window, "innerHeight", { value: 844, configurable: true })
    refreshViewportClass()
    expect(document.documentElement.style.getPropertyValue("--gora-vvh")).toBe("400px")
    expect(document.documentElement.dataset.keyboard).toBe("")
    setWidth(1200); refreshViewportClass()
    expect(document.documentElement.style.getPropertyValue("--gora-vvh")).toBe("")
    expect(document.documentElement.dataset.keyboard).toBeUndefined()
    // pinch-zoom shrinks the visual viewport too, but it is not a keyboard
    Object.defineProperty(window, "visualViewport", { configurable: true, value: { height: 400, scale: 2, offsetTop: 0, addEventListener: () => {} } })
    setWidth(390); refreshViewportClass()
    expect(document.documentElement.dataset.keyboard).toBeUndefined()
    setWidth(1200); refreshViewportClass()
    Object.defineProperty(window, "visualViewport", { configurable: true, value: undefined })
  })
})

describe("the phone gate and Electron", () => {
  afterEach(() => { delete (window as { desktopApi?: unknown }).desktopApi; delete (window as { goraWeb?: unknown }).goraWeb })

  it("a browser is never Electron; the web build's desktopApi shim is not Electron either", () => {
    expect(isElectronApp()).toBe(false)
    ;(window as { desktopApi?: unknown }).desktopApi = {}
    expect(isElectronApp()).toBe(true)
    ;(window as { goraWeb?: unknown }).goraWeb = { web: true }
    expect(isElectronApp()).toBe(false)
  })

  it("Electron never gets the phone class: a narrow window is the tablet", () => {
    expect(classifyViewport(390, true)).toBe("tablet")
    expect(classifyViewport(720, true)).toBe("tablet")
    expect(classifyViewport(390, false)).toBe("phone")
    expect(classifyViewport(900, true)).toBe("tablet")
    expect(classifyViewport(1280, true)).toBe("desktop")
  })

  it("isPhoneShell follows the class", () => {
    setWidth(390); refreshViewportClass()
    expect(isPhoneShell()).toBe(true)
    setWidth(900); refreshViewportClass()
    expect(isPhoneShell()).toBe(false)
  })
})
