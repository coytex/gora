/** Install-offer logic, DOM-free so it can be tested: when to show «Установить», and which kind of hint. */

export type InstallMode = "none" | "prompt" | "ios"

export interface InstallEnv {
  standalone: boolean
  userAgent: string
  platform: string
  maxTouchPoints: number
  /** A `beforeinstallprompt` event was captured (Chromium on Android and desktop). */
  hasPrompt: boolean
}

export const INSTALL_DISMISS_MS = 30 * 24 * 60 * 60 * 1000

export function isIosSafari(env: Pick<InstallEnv, "userAgent" | "platform" | "maxTouchPoints">): boolean {
  const ios = /iPhone|iPad|iPod/.test(env.userAgent) || (env.platform === "MacIntel" && env.maxTouchPoints > 1)
  // Only Safari can add to the home screen on iOS 16 and older; other iOS browsers show the hint too, they all share WebKit.
  return ios && /AppleWebKit/.test(env.userAgent)
}

export function detectInstallMode(env: InstallEnv): InstallMode {
  if (env.standalone) return "none"
  if (env.hasPrompt) return "prompt"
  return isIosSafari(env) ? "ios" : "none"
}

export function dismissedRecently(dismissedAt: number | null, now: number): boolean {
  return dismissedAt !== null && Number.isFinite(dismissedAt) && now - dismissedAt < INSTALL_DISMISS_MS
}
