// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"

const state = { failLoad: false, lossHandler: null as null | (() => void), disposed: 0 }
vi.mock("@xterm/xterm", () => ({ Terminal: class {} }))
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }))
vi.mock("@xterm/addon-serialize", () => ({ SerializeAddon: class {} }))
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }))
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    onContextLoss(handler: () => void) { state.lossHandler = handler }
    dispose() { state.disposed += 1 }
  },
}))
vi.mock("./config", () => ({ TERMINAL_OPTIONS: {}, TERMINAL_THEME_DARK: {}, TERMINAL_THEME_LIGHT: {}, getTerminalTheme: () => ({}), RESIZE_DEBOUNCE_MS: 10 }))

import { loadRenderer } from "./helpers"

const xterm = (fail: boolean) => ({ loadAddon: () => { if (fail) throw new Error("WebGL2 not supported") } }) as never

describe("loadRenderer", () => {
  it("uses WebGL when it loads", () => {
    const seen: Array<[string, string | undefined]> = []
    const r = loadRenderer(xterm(false), (n, why) => seen.push([n, why]))
    expect(r.name).toBe("webgl")
    expect(seen).toEqual([["webgl", undefined]])
  })

  it("draws with the DOM renderer on request (the phone shell) and never touches WebGL", () => {
    const seen: Array<[string, string | undefined]> = []
    let loaded = 0
    const probe = { loadAddon: () => { loaded += 1 } } as never
    const r = loadRenderer(probe, (n, why) => seen.push([n, why]), { webgl: false })
    expect(r.name).toBe("dom")
    expect(loaded).toBe(0)
    expect(seen).toEqual([["dom", "phone"]])
  })

  it("falls back to the DOM renderer when WebGL cannot load, and says why", () => {
    const seen: Array<[string, string | undefined]> = []
    const r = loadRenderer(xterm(true), (n, why) => seen.push([n, why]))
    expect(r.name).toBe("dom")
    expect(seen).toEqual([["dom", "load-failed"]])
    expect(() => r.dispose()).not.toThrow()
  })

  it("switches to the DOM renderer when the GL context is lost", () => {
    const seen: string[] = []
    state.disposed = 0
    const r = loadRenderer(xterm(false), (n, why) => seen.push(`${n}:${why ?? ""}`))
    state.lossHandler?.()
    expect(r.name).toBe("dom")
    expect(seen).toEqual(["webgl:", "dom:context-lost"])
    expect(state.disposed).toBe(1)
    r.dispose()
    expect(state.disposed).toBe(1)
  })
})
