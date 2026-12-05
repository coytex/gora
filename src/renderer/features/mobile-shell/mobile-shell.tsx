import type { ReactNode } from "react"
import { useEffect } from "react"
import { useAtom, useAtomValue } from "jotai"
import { dashboardSectionAtom, desktopViewAtom, rootViewAtom, selectedAgentChatIdAtom } from "../agents/atoms"
import "./mobile.css"
import "./phone/phone.css"
import "./phone/areas"
import { PhoneChrome } from "./phone/phone-chrome"
import { PhoneStage } from "./phone/phone-stage"
import { mobileDrawerOpenAtom } from "./state"
import { useViewportClass } from "./viewport"

/**
 * Everything the responsive shell adds around the unchanged renderer. Desktop gets nothing. Tablet gets the backdrop of its
 * sidebar drawer (the 72px rail stays). Phone gets the phone shell (features/mobile-shell/phone, docs/PHONE-SHELL.md): the
 * 4-tab bar, the agents pill, the sheet host and the one navigation/history model.
 */
export function MobileChrome() {
  const viewport = useViewportClass()
  const [drawer, setDrawer] = useAtom(mobileDrawerOpenAtom)
  const place = [useAtomValue(rootViewAtom), useAtomValue(dashboardSectionAtom), useAtomValue(desktopViewAtom), useAtomValue(selectedAgentChatIdAtom)].join("|")
  // Any move to another screen puts the tablet drawer away
  useEffect(() => { setDrawer(false) }, [place, setDrawer])
  // Leaving the narrow layouts must not leave the drawer open behind a desktop window
  useEffect(() => { if (viewport !== "tablet") setDrawer(false) }, [viewport, setDrawer])
  if (viewport === "desktop") return null
  return (
    <>
      {viewport === "tablet" && <div className="gora-m-backdrop" data-open={drawer || undefined} onClick={() => setDrawer(false)} aria-hidden="true" />}
      {viewport === "phone" && <PhoneChrome />}
    </>
  )
}

/** The work surface's content: on a phone the phone stage (which keeps `children` mounted underneath), otherwise `children` as they are. */
export function ContentHost({ children }: { children: ReactNode }) {
  const viewport = useViewportClass()
  return viewport === "phone" ? <PhoneStage legacy={children} /> : <>{children}</>
}
