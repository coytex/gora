// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest"
import { hasMacChrome, macChromeOverride, MAC_CHROME_OVERRIDE_KEY } from "./platform"

const setPlatform = (platform: string | null) => {
  ;(window as unknown as { desktopApi?: unknown }).desktopApi = platform ? { platform } : undefined
}

afterEach(() => {
  setPlatform(null)
  localStorage.clear()
})

describe("the macOS window chrome override", () => {
  it("is off by default", () => {
    setPlatform("linux")
    expect(macChromeOverride()).toBe(false)
    expect(hasMacChrome()).toBe(false)
  })

  it("is on only with the key set to exactly 1", () => {
    setPlatform("linux")
    for (const value of ["0", "true", "yes", ""]) {
      localStorage.setItem(MAC_CHROME_OVERRIDE_KEY, value)
      expect(macChromeOverride()).toBe(false)
    }
    localStorage.setItem(MAC_CHROME_OVERRIDE_KEY, "1")
    expect(macChromeOverride()).toBe(true)
    expect(hasMacChrome()).toBe(true)
    setPlatform(null)
    expect(macChromeOverride()).toBe(true)
  })

  it("never does anything on a real Mac, which has the chrome by itself", () => {
    setPlatform("darwin")
    localStorage.setItem(MAC_CHROME_OVERRIDE_KEY, "1")
    expect(macChromeOverride()).toBe(false)
    expect(hasMacChrome()).toBe(true)
    localStorage.clear()
    expect(hasMacChrome()).toBe(true)
  })

  it("is off when storage throws", () => {
    setPlatform("linux")
    const original = Storage.prototype.getItem
    Storage.prototype.getItem = () => {
      throw new Error("blocked")
    }
    try {
      expect(macChromeOverride()).toBe(false)
    } finally {
      Storage.prototype.getItem = original
    }
  })
})
