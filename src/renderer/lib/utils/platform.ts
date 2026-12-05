/**
 * Platform detection utilities for Agents Desktop
 *
 * Detects whether the app is running in Electron desktop app
 * and provides platform-specific shortcuts
 */

import { formatShortcutText, usesCtrlAsCmd } from "../../../shared/platform-keys"

/**
 * Check if running inside Electron desktop app
 */
export function isDesktopApp(): boolean {
  if (typeof window === "undefined") return false
  return !!window.desktopApi
}

/**
 * True in the browser build (vite.web.config.ts): the web entry (src/web/main.tsx) installs `window.goraWeb` before the
 * renderer boots. Used only to leave out what needs this Mac (installing a server over SSH, the SSH tunnel); everything
 * else asks for the capability it needs, not for the platform.
 */
export function isWebBuild(): boolean {
  return typeof window !== "undefined" && (window as { goraWeb?: { web?: boolean } }).goraWeb?.web === true
}

/**
 * Get the current platform
 */
export function getPlatform(): "darwin" | "win32" | "linux" | "unknown" {
  if (typeof window !== "undefined" && window.desktopApi?.platform) {
    return window.desktopApi.platform as "darwin" | "win32" | "linux"
  }
  return "unknown"
}

/**
 * Check if running on macOS
 */
export function isMacOS(): boolean {
  return getPlatform() === "darwin"
}

/**
 * Check if running on Windows
 */
export function isWindows(): boolean {
  return getPlatform() === "win32"
}

/**
 * Check if running on Linux
 */
export function isLinux(): boolean {
  return getPlatform() === "linux"
}

/**
 * Off the Mac the "cmd" of every hotkey is Ctrl and keycaps are words (Ctrl, Alt, Shift). The mapping lives in
 * shared/platform-keys; these bind it to the running platform. Use them wherever a shortcut is checked or shown.
 */
export function usesCtrlAsPrimary(): boolean {
  return usesCtrlAsCmd(getPlatform())
}

/** True when the event carries the platform's primary modifier: ⌘ on the Mac, Ctrl on Windows and Linux (and not the other one). */
export function hasPrimaryModifier(event: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return usesCtrlAsPrimary() ? event.ctrlKey && !event.metaKey : event.metaKey && !event.ctrlKey
}

/** A shortcut written with Mac glyphs ("⌘⇧K"), as this platform shows it ("Ctrl+Shift+K"). Text without glyphs is unchanged. */
export function shortcutLabel(text: string): string {
  return formatShortcutText(text, getPlatform())
}

/** The modifier key's own name on this platform, for sentences like «Ctrl-клик». */
export function primaryModifierName(): string {
  return usesCtrlAsPrimary() ? "Ctrl" : "⌘"
}

/**
 * Get the correct shortcut display string based on platform
 * In web browser: uses Option (⌥) modifier for shortcuts that would conflict
 * In Electron: uses simpler shortcuts without Option
 *
 * @param webShortcut - Shortcut string for web browser (e.g., "⌥⌘N")
 * @param desktopShortcut - Shortcut string for desktop app (e.g., "⌘N")
 */
export function getShortcutDisplay(
  webShortcut: string,
  desktopShortcut: string,
): string {
  return shortcutLabel(isDesktopApp() ? desktopShortcut : webShortcut)
}

/**
 * Get the correct hotkey string for registration
 *
 * @param webHotkey - Hotkey for web browser (e.g., "opt+cmd+n")
 * @param desktopHotkey - Hotkey for desktop app (e.g., "cmd+n")
 */
export function getHotkey(webHotkey: string, desktopHotkey: string): string {
  return isDesktopApp() ? desktopHotkey : webHotkey
}

/**
 * Shortcut mappings for common actions
 * Each entry has both web and desktop variants
 */
export const SHORTCUTS = {
  newAgent: {
    web: { hotkey: "opt+cmd+n", display: "⌥⌘N" },
    desktop: { hotkey: "cmd+n", display: "⌘N" },
  },
  newTab: {
    web: { hotkey: "opt+cmd+t", display: "⌥⌘T" },
    desktop: { hotkey: "cmd+t", display: "⌘T" },
  },
  closeTab: {
    web: { hotkey: "opt+cmd+w", display: "⌥⌘W" },
    desktop: { hotkey: "cmd+w", display: "⌘W" },
  },
  prevTab: {
    web: { hotkey: "opt+cmd+[", display: "⌥⌘[" },
    desktop: { hotkey: "cmd+[", display: "⌘[" },
  },
  nextTab: {
    web: { hotkey: "opt+cmd+]", display: "⌥⌘]" },
    desktop: { hotkey: "cmd+]", display: "⌘]" },
  },
  archiveAgent: {
    web: { hotkey: "opt+cmd+e", display: "⌥⌘E" },
    desktop: { hotkey: "cmd+e", display: "⌘E" },
  },
  quickSwitchAgents: {
    web: { hotkey: "opt+ctrl+tab", display: "⌥⌃Tab" },
    desktop: { hotkey: "opt+ctrl+tab", display: "⌥⌃Tab" },
  },
  quickSwitchSubChats: {
    web: { hotkey: "ctrl+tab", display: "⌃Tab" },
    desktop: { hotkey: "ctrl+tab", display: "⌃Tab" },
  },
  preview: {
    web: { hotkey: "opt+cmd+p", display: "⌥⌘P" },
    desktop: { hotkey: "cmd+p", display: "⌘P" },
  },
  toggleSidebar: {
    web: { hotkey: "cmd+backslash", display: "⌘\\" },
    desktop: { hotkey: "cmd+backslash", display: "⌘\\" },
  },
  settings: {
    web: { hotkey: "cmd+comma", display: "⌘," },
    desktop: { hotkey: "cmd+comma", display: "⌘," },
  },
  invite: {
    web: { hotkey: "cmd+shift+i", display: "⌘⇧I" },
    desktop: { hotkey: "cmd+shift+i", display: "⌘⇧I" },
  },
  focusChat: {
    web: { hotkey: "cmd+d", display: "⌘D" },
    desktop: { hotkey: "cmd+d", display: "⌘D" },
  },
  shortcuts: {
    web: { hotkey: "?", display: "?" },
    desktop: { hotkey: "?", display: "?" },
  },
  terminal: {
    web: { hotkey: "cmd+j", display: "⌘J" },
    desktop: { hotkey: "cmd+j", display: "⌘J" },
  },
} as const

export type ShortcutKey = keyof typeof SHORTCUTS

/**
 * Get shortcut info for the current platform
 */
export function getShortcut(key: ShortcutKey): { hotkey: string; display: string } {
  const shortcut = SHORTCUTS[key]
  return isDesktopApp() ? shortcut.desktop : shortcut.web
}

/**
 * Get shortcut display string for the current platform
 */
export function getShortcutKey(key: ShortcutKey): string {
  return shortcutLabel(getShortcut(key).display)
}

/**
 * Get hotkey string for the current platform
 */
export function getShortcutHotkey(key: ShortcutKey): string {
  return getShortcut(key).hotkey
}

/**
 * React hook to get platform-aware shortcut (re-renders on mount)
 */
export function useShortcut(key: ShortcutKey): { hotkey: string; display: string } {
  // This will be correct after hydration
  // SSR will use web variant, then client will update if desktop
  if (typeof window === "undefined") {
    return SHORTCUTS[key].web
  }
  return getShortcut(key)
}

/**
 * Development only: draw the macOS window chrome (the zone of the traffic lights) on another platform, so the seat (a
 * Linux build) can show it. Off unless this localStorage key is "1"; it never does anything on a real Mac.
 */
export const MAC_CHROME_OVERRIDE_KEY = "gora:dev:mac-chrome"

export function macChromeOverride(): boolean {
  if (isMacOS()) return false
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(MAC_CHROME_OVERRIDE_KEY) === "1"
  } catch {
    return false
  }
}

/** The window has the macOS chrome: real macOS, or the development override. */
export function hasMacChrome(): boolean {
  return isMacOS() || macChromeOverride()
}
