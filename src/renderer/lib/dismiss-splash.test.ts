// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { dismissSplash, SPLASH_FADE_MS } from "./dismiss-splash"

describe("dismissSplash", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => setTimeout(cb, 16))
    document.body.innerHTML = `<div id="root"></div><div class="loading-container"><div class="loading-logo"></div></div>`
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("keeps the splash until React has rendered, then removes it after the fade", () => {
    dismissSplash()
    vi.advanceTimersByTime(1000)
    expect(document.querySelector(".loading-container")).not.toBeNull()
    document.getElementById("root")!.appendChild(document.createElement("div"))
    vi.advanceTimersByTime(16)
    expect(document.querySelector(".loading-container")).not.toBeNull()
    vi.advanceTimersByTime(SPLASH_FADE_MS + 100)
    expect(document.querySelector(".loading-container")).toBeNull()
  })
})
