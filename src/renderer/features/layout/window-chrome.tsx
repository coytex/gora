import { useEffect, useState } from "react"
import { useAtomValue } from "jotai"
import { isFullscreenAtom } from "../../lib/atoms"
import { useT } from "../../lib/i18n"
import { hasMacChrome } from "../../lib/utils/platform"

/** The window shows the app's own window controls (macOS chrome, not fullscreen; the native lights are hidden then). */
export function useMacLights(): boolean {
  const fullscreen = useAtomValue(isFullscreenAtom)
  return hasMacChrome() && !fullscreen
}

function useWindowFocused(): boolean {
  const [focused, setFocused] = useState(() => (typeof document === "undefined" ? true : document.hasFocus()))
  useEffect(() => {
    const unsubscribe = window.desktopApi?.onFocusChange?.(setFocused)
    const on = () => setFocused(true)
    const off = () => setFocused(false)
    window.addEventListener("focus", on)
    window.addEventListener("blur", off)
    return () => {
      unsubscribe?.()
      window.removeEventListener("focus", on)
      window.removeEventListener("blur", off)
    }
  }, [])
  return focused
}

/**
 * The window controls, in the top-left of the main sidebar (left-aligned with its rows): close, minimize, fullscreen. Three 10 px
 * circles, 6 px apart, each a 16×20 px button. Red / yellow / green while the window is focused, grey otherwise; the glyphs
 * show when the group is hovered. Green toggles fullscreen, Alt + green zooms (maximizes). The row around the buttons is
 * the window's drag handle (the buttons are not part of it).
 */
export function WindowControls() {
  const t = useT()
  const focused = useWindowFocused()
  const api = () => window.desktopApi
  return (
    <div className="gora-window-bar" onDoubleClick={() => void api()?.windowMaximize?.()}>
      <div className="gora-window-controls" role="group" data-focused={focused || undefined} data-window-controls="">
        <button type="button" aria-label={t("shell.windowControls.close")} data-window-close="" onClick={() => void api()?.windowClose?.()}>
          <span className="gora-window-dot">
            <svg viewBox="0 0 6 6" aria-hidden="true"><path d="M1 1l4 4M5 1L1 5" /></svg>
          </span>
        </button>
        <button type="button" aria-label={t("shell.windowControls.minimize")} data-window-minimize="" onClick={() => void api()?.windowMinimize?.()}>
          <span className="gora-window-dot">
            <svg viewBox="0 0 6 6" aria-hidden="true"><path d="M1 3h4" /></svg>
          </span>
        </button>
        <button
          type="button"
          aria-label={t("shell.windowControls.fullscreen")}
          data-window-fullscreen=""
          onClick={(event) => void (event.altKey ? api()?.windowMaximize?.() : api()?.windowToggleFullscreen?.())}
        >
          <span className="gora-window-dot">
            <svg viewBox="0 0 6 6" aria-hidden="true"><path d="M1 5L5 1M1.2 3.2V5h1.8M4.8 2.8V1H3" /></svg>
          </span>
        </button>
      </div>
    </div>
  )
}
