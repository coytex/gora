import { useSyncExternalStore } from "react"

/**
 * True only inside the real Electron app. The web build also installs a `window.desktopApi` shim (src/web/desktop-api.ts), but it
 * marks the page with `window.goraWeb.web`, so «desktopApi without goraWeb.web» is Electron and nothing else.
 */
export function isElectronApp(): boolean {
  if (typeof window === "undefined") return false
  const win = window as { desktopApi?: unknown; goraWeb?: { web?: boolean } }
  return !!win.desktopApi && win.goraWeb?.web !== true
}

/**
 * The three layouts of one renderer. Desktop (from 1024px) is the app as it always was; tablet (768-1023) folds the
 * sidebar to its 72px rail; phone (under 768, browsers only) swaps the sidebar for the phone shell (features/mobile-shell/phone). The class is written to
 * `<html data-viewport>`, so every responsive rule in mobile.css hangs on it and nothing below 1024px can touch the desktop.
 */
export type ViewportClass = "desktop" | "tablet" | "phone"

export const PHONE_MAX_WIDTH = 767
const LANDSCAPE_PHONE_MAX_HEIGHT = 500

/** A touch device whose short side is phone-sized, even though its width passes 767px (a phone in landscape). */
export function isLandscapePhone(): boolean {
  if (typeof window === "undefined") return false
  const short = Math.min(window.innerWidth, window.innerHeight)
  const coarse = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse) and (hover: none)").matches
  return coarse && short <= LANDSCAPE_PHONE_MAX_HEIGHT && window.innerWidth <= 1000
}
export const TABLET_MAX_WIDTH = 1023

/**
 * The phone shell is for browsers and phones only: a narrow window of the Electron app (its minimum is 720px) is laid out as the
 * tablet (rail + drawer) and never gets the phone shell, its bottom bar or its history.
 */
export function classifyViewport(width: number, electron: boolean = isElectronApp(), handheld: boolean = isLandscapePhone()): ViewportClass {
  if (width <= PHONE_MAX_WIDTH) return electron ? "tablet" : "phone"
  // A phone turned sideways (812-932px wide, under ~500px tall, touch only) keeps the phone shell
  if (handheld && !electron) return "phone"
  if (width <= TABLET_MAX_WIDTH) return "tablet"
  return "desktop"
}

let current: ViewportClass = typeof window === "undefined" ? "desktop" : classifyViewport(window.innerWidth)
const listeners = new Set<() => void>()

function apply(next: ViewportClass) {
  if (typeof document !== "undefined") document.documentElement.dataset.viewport = next
  if (next === current) return
  current = next
  for (const listener of listeners) listener()
}

if (typeof window !== "undefined") {
  apply(classifyViewport(window.innerWidth))
  window.addEventListener("resize", () => apply(classifyViewport(window.innerWidth)))
  window.addEventListener("orientationchange", () => apply(classifyViewport(window.innerWidth)))
}

/**
 * Phone: the page is as tall as the VISUAL viewport, so the on-screen keyboard shrinks the chat instead of covering the
 * composer (iOS does not shrink 100dvh for the keyboard); a keyboard that is up hides the bottom bar.
 */
function syncVisualViewport() {
  const root = document.documentElement
  const visual = window.visualViewport
  if (current !== "phone" || !visual) {
    root.style.removeProperty("--gora-vvh")
    delete root.dataset.keyboard
    return
  }
  root.style.setProperty("--gora-vvh", `${Math.round(visual.height)}px`)
  // Pinch-zoom shrinks visualViewport too: only an unzoomed shrink is a keyboard
  if ((visual.scale ?? 1) <= 1.01 && visual.height < window.innerHeight * 0.75) root.dataset.keyboard = ""
  else delete root.dataset.keyboard
  // iOS scrolls the page up under the keyboard: keep the top pinned
  if (visual.offsetTop > 0) window.scrollTo(0, 0)
}

if (typeof window !== "undefined") {
  window.visualViewport?.addEventListener("resize", syncVisualViewport)
  window.visualViewport?.addEventListener("scroll", syncVisualViewport)
  listeners.add(syncVisualViewport)
  syncVisualViewport()
}

export function getViewportClass(): ViewportClass {
  return current
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The phone gate: true while the phone shell is the layout (under 768px, never in the Electron app). */
export function isPhoneShell(): boolean {
  return current === "phone"
}

/** React form of {@link isPhoneShell}; re-renders only when the gate flips. */
export function usePhoneShell(): boolean {
  return useViewportClass() === "phone"
}

/** The current layout class; re-renders only when it changes (not on every resize frame). */
export function useViewportClass(): ViewportClass {
  return useSyncExternalStore(subscribe, getViewportClass, () => "desktop")
}

/** Test seam: re-reads the window width. */
export function refreshViewportClass() {
  apply(classifyViewport(window.innerWidth))
}
