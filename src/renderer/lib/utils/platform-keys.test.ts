// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest"
import { getShortcutKey, hasPrimaryModifier, shortcutLabel, usesCtrlAsPrimary } from "./platform"

const setPlatform = (platform: string | undefined) => {
  ;(window as unknown as { desktopApi?: { platform: string } }).desktopApi = platform ? { platform } : undefined
}
afterEach(() => setPlatform(undefined))

describe("shortcut helpers follow the running platform", () => {
  it("show Ctrl, Alt and Shift as words on Windows and Linux", () => {
    for (const platform of ["win32", "linux"]) {
      setPlatform(platform)
      expect(usesCtrlAsPrimary()).toBe(true)
      expect(shortcutLabel("⌘K")).toBe("Ctrl+K")
      expect(shortcutLabel("⌥⌘N")).toBe("Ctrl+Alt+N")
      expect(getShortcutKey("invite")).toBe("Ctrl+Shift+I")
    }
  })

  it("keep the glyphs on the Mac", () => {
    setPlatform("darwin")
    expect(usesCtrlAsPrimary()).toBe(false)
    expect(shortcutLabel("⌘K")).toBe("⌘K")
    expect(getShortcutKey("invite")).toBe("⌘⇧I")
  })

  it("tell the primary modifier of the platform", () => {
    setPlatform("linux")
    expect(hasPrimaryModifier({ ctrlKey: true, metaKey: false })).toBe(true)
    expect(hasPrimaryModifier({ ctrlKey: false, metaKey: true })).toBe(false)
    setPlatform("darwin")
    expect(hasPrimaryModifier({ ctrlKey: false, metaKey: true })).toBe(true)
    expect(hasPrimaryModifier({ ctrlKey: true, metaKey: false })).toBe(false)
  })
})
