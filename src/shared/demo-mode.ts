/**
 * Demo mode: `GORA_DEMO=1` starts a separate, isolated Gora instance used to
 * record the landing screenshots and video. In it no provider is ever reached
 * (every turn gets a canned reply), nothing resumes or starts on its own, and
 * machine data (disk, CLI sign-ins, model catalogs) is canned. With the flag
 * off nothing changes.
 *
 * Read at call time so tests can toggle it. Main process and preload only;
 * the renderer sees it as `window.goraDemo`.
 */
import { isLocale, type Locale } from "./i18n"

export const DEMO_MODE_ENV = "GORA_DEMO"

export function isDemoMode(): boolean {
  return typeof process !== "undefined" && process.env?.[DEMO_MODE_ENV] === "1"
}

/** The interface language forced for this run: GORA_UI_LANG wins; a demo instance (GORA_DEMO=1) is English otherwise. */
export function forcedUiLang(env: Record<string, string | undefined>): Locale | undefined {
  if (isLocale(env.GORA_UI_LANG)) return env.GORA_UI_LANG
  return env.GORA_DEMO === "1" ? "en" : undefined
}
