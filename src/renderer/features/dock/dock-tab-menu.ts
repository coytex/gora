import { atom, useAtomValue, useSetAtom } from "jotai"
import { useEffect, useRef, type ComponentType } from "react"
import type { TabId } from "./dock-model"

/**
 * One «⋯» per dock group: a tab can hand its own actions (the preview's console, screenshot, ...) to the dock's
 * menu instead of drawing a second «⋯» inside its body. The tab registers a getter once; the menu reads it when it opens.
 */
export interface DockMenuItem {
  id: string
  label: string
  icon?: ComponentType<{ className?: string }>
  disabled?: boolean
  /** Draws a check mark (a toggle) */
  checked?: boolean
  separatorBefore?: boolean
  onSelect: () => void
}

type Getter = () => DockMenuItem[]

const dockTabMenuAtom = atom<Partial<Record<TabId, Getter>>>({})

/** The getter of the tab's own menu items, if the tab registered one. */
export function useDockTabMenu(tab: TabId | null): Getter | null {
  const all = useAtomValue(dockTabMenuAtom)
  return (tab && all[tab]) || null
}

/** Register the tab's items while it is mounted; `build` may change on every render. */
export function useRegisterDockTabMenu(tab: TabId, build: Getter) {
  const set = useSetAtom(dockTabMenuAtom)
  const ref = useRef(build)
  ref.current = build
  useEffect(() => {
    const getter: Getter = () => ref.current()
    set((prev) => ({ ...prev, [tab]: getter }))
    return () =>
      set((prev) => {
        if (prev[tab] !== getter) return prev
        const { [tab]: _removed, ...rest } = prev
        return rest
      })
  }, [tab, set])
}
