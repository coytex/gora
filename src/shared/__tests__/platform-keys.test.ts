import { describe, expect, it } from "vitest"
import { formatShortcutText, platformHotkey, usesCtrlAsCmd } from "../platform-keys"

describe("platform keys", () => {
  it("treats Windows and Linux as Ctrl platforms, the Mac and the unknown as ⌘", () => {
    expect(usesCtrlAsCmd("win32")).toBe(true)
    expect(usesCtrlAsCmd("linux")).toBe(true)
    expect(usesCtrlAsCmd("darwin")).toBe(false)
    expect(usesCtrlAsCmd(undefined)).toBe(false)
  })

  it("writes Mac glyph shortcuts as words off the Mac", () => {
    for (const platform of ["win32", "linux"]) {
      expect(formatShortcutText("⌘K", platform)).toBe("Ctrl+K")
      expect(formatShortcutText("⌘⇧I", platform)).toBe("Ctrl+Shift+I")
      expect(formatShortcutText("⇧⌘G", platform)).toBe("Ctrl+Shift+G")
      expect(formatShortcutText("⌥⌘O", platform)).toBe("Ctrl+Alt+O")
      expect(formatShortcutText("⌃Tab", platform)).toBe("Ctrl+Tab")
      expect(formatShortcutText("⌥⌃Tab", platform)).toBe("Ctrl+Alt+Tab")
      expect(formatShortcutText("⌘↵", platform)).toBe("Ctrl+Enter")
      expect(formatShortcutText("⌘⌫", platform)).toBe("Ctrl+Backspace")
      expect(formatShortcutText("⌘F12", platform)).toBe("Ctrl+F12")
      expect(formatShortcutText("⇧F12", platform)).toBe("Shift+F12")
      expect(formatShortcutText("⌘", platform)).toBe("Ctrl")
      expect(formatShortcutText("⌘-клик — открыть ссылку", platform)).toBe("Ctrl-клик — открыть ссылку")
      expect(formatShortcutText("Жирный · ⌘B", platform)).toBe("Жирный · Ctrl+B")
    }
  })

  it("leaves the Mac, an unknown platform and text without glyphs alone", () => {
    expect(formatShortcutText("⌘⇧I", "darwin")).toBe("⌘⇧I")
    expect(formatShortcutText("⌘K", undefined)).toBe("⌘K")
    expect(formatShortcutText("Ctrl+K", "win32")).toBe("Ctrl+K")
    // a bare ↵ outside a shortcut is a line-break mark, not a key
    expect(formatShortcutText("команда с ↵ внутри", "linux")).toBe("команда с ↵ внутри")
  })

  it("maps the cmd of a stored hotkey to ctrl off the Mac only", () => {
    expect(platformHotkey("cmd+shift+k", "linux")).toBe("ctrl+shift+k")
    expect(platformHotkey("meta+k", "win32")).toBe("ctrl+k")
    expect(platformHotkey("opt+cmd+n", "darwin")).toBe("opt+cmd+n")
    expect(platformHotkey("ctrl+tab", "linux")).toBe("ctrl+tab")
  })
})
