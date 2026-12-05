import { atom, useAtom } from "jotai"
import { mainSidebarFoldedAtom } from "../agents/atoms"
import { useViewportClass } from "./viewport"

/** The sidebar as a drawer over the content on tablet (the 72px rail stays). Phone has no drawer: its shell is features/mobile-shell/phone. */
export const mobileDrawerOpenAtom = atom(false)

export interface SidebarFold {
  /** What the sidebar draws: folded to the icon rail or open. */
  folded: boolean
  /** The header's «Развернуть меню» button shows. */
  showUnfold: boolean
  toggle: () => void
  unfold: () => void
}

/**
 * One answer to «is the main sidebar folded» for every viewport. Desktop keeps the persisted fold atom; tablet is always the
 * rail and the fold button opens the drawer; phone has no sidebar at all (the bottom bar replaced it), so no button either.
 */
export function useSidebarFold(): SidebarFold {
  const viewport = useViewportClass()
  const [folded, setFolded] = useAtom(mainSidebarFoldedAtom)
  const [drawer, setDrawer] = useAtom(mobileDrawerOpenAtom)
  if (viewport === "desktop") return { folded, showUnfold: folded, toggle: () => setFolded((value) => !value), unfold: () => setFolded(false) }
  return {
    folded: viewport === "tablet" ? !drawer : false,
    showUnfold: viewport === "tablet",
    toggle: () => setDrawer((value) => !value),
    unfold: () => setDrawer(true),
  }
}
