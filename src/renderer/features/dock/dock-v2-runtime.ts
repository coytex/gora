/**
 * The runtime side of the v2 dock: the flag, which tabs are on screen, which tab to bring forward. Kept apart from
 * dock-v2-atoms (the stored layout) so dock-atoms can use them without an import cycle.
 */
import { atom } from "jotai"
import type { TabId } from "./dock-model"


// ============================================================================
// Runtime: which tabs are on screen, which tab to bring forward
// ============================================================================

/** Per project: the tabs that are the active tab of a group on screen. Published by the engine, read by `useDock`. */
export const dockV2ShownAtom = atom<Record<string, readonly TabId[]>>({})

export const dockV2ShownWriteAtom = atom(null, (get, set, arg: { projectKey: string; tabs: readonly TabId[] }) => {
  const all = get(dockV2ShownAtom)
  const prev = all[arg.projectKey]
  if (prev && prev.length === arg.tabs.length && prev.every((t, i) => t === arg.tabs[i])) return
  set(dockV2ShownAtom, { ...all, [arg.projectKey]: arg.tabs })
})

export interface DockActivateRequest {
  projectKey: string
  tab: TabId
  nonce: number
}

/** «Открыть X» in v2: the engine makes the tab the active one of its group. */
export const dockV2ActivateAtom = atom<DockActivateRequest | null>(null)

export interface DockCollapseRequest {
  projectKey: string
  /** The tab whose group folds; absent: the group that has the focus, else the active one */
  tab?: TabId
  nonce: number
}

/** ⌘⌥\\ (and the group's own button, which goes through the engine directly): fold a group to a rail. */
export const dockV2CollapseAtom = atom<DockCollapseRequest | null>(null)
