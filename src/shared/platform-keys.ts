/**
 * Keyboard shortcuts across desktop platforms.
 *
 * The app is written with Mac glyphs and "cmd" hotkeys. Off the Mac the same shortcut is Ctrl (cmd → Ctrl),
 * Option is Alt, and keycaps are written as words: ⌘K becomes Ctrl+K. This file is the one place that knows
 * the mapping; the renderer's `lib/utils/platform.ts` binds it to the running platform.
 */
export type DesktopPlatform = "darwin" | "win32" | "linux"

/** Ctrl stands in for ⌘ on every platform except the Mac. An unknown platform (tests, web) behaves like the Mac. */
export function usesCtrlAsCmd(platform: string | null | undefined): boolean {
  return platform === "win32" || platform === "linux"
}

const MODIFIER_WORD: Record<string, string> = { "⌘": "Ctrl", "⌃": "Ctrl", "⌥": "Alt", "⇧": "Shift" }
const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift"]
const KEY_WORD: Record<string, string> = { "↵": "Enter", "⌫": "Backspace", "⌦": "Delete" }
const SHORTCUT_GLYPHS = /([⌘⌃⌥⇧]+)([A-Za-z0-9]+|[^\s⌘⌃⌥⇧])?/g

/**
 * Rewrites Mac glyph shortcuts inside a text for a non-Mac platform: "⌘⇧I" → "Ctrl+Shift+I", "⌘-клик" → "Ctrl-клик",
 * a lone "⌘" → "Ctrl". On the Mac (or an unknown platform) the text is returned unchanged.
 */
export function formatShortcutText(text: string, platform: string | null | undefined): string {
  if (!usesCtrlAsCmd(platform) || !/[⌘⌃⌥⇧]/.test(text)) return text
  return text.replace(SHORTCUT_GLYPHS, (_match, glyphs: string, key: string | undefined) => {
    const words = [...new Set([...glyphs].map(glyph => MODIFIER_WORD[glyph]!))].sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b))
    const mods = words.join("+")
    if (!key) return mods
    if (key === "-" || key === "‐") return `${mods}${key}`
    return `${mods}+${KEY_WORD[key] ?? key}`
  })
}

/** The hotkey string written for the Mac ("cmd+shift+k") as the platform sees it: cmd is ctrl off the Mac. */
export function platformHotkey(hotkey: string, platform: string | null | undefined): string {
  if (!usesCtrlAsCmd(platform)) return hotkey
  return hotkey.split("+").map(part => (part.toLowerCase() === "cmd" || part.toLowerCase() === "meta" ? "ctrl" : part)).join("+")
}
