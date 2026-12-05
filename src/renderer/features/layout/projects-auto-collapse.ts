/**
 * Level B of the narrow window (spec section 5): while the right dock needs the room, the projects list folds to
 * the rail and comes back by itself once the row has 40 px to spare (`fitLayout` decides both). If the owner brings
 * the list back himself (⌘\, the titlebar button), his choice wins and the row goes to level C instead.
 *
 * The fold is runtime state only: `agentsSidebarOpenAtom` keeps the owner's own choice, so a restart never starts
 * with a list that only level B had folded.
 */
import { useAtomValue, useSetAtom } from "jotai"
import { useEffect, useRef, useState } from "react"
import { chatDockFoldFitAtom, dockProjectsFitOptionsAtom } from "../dock/dock-fit-atoms"
import type { DockFit, FitOptions } from "../dock/dock-model"

export interface ProjectsFold {
  /** Level B folded the list now */
  autoCollapsed: boolean
  /** The owner brought the list back while it was folded: do not fold it again until the row has room */
  userExpanded: boolean
}

export const INITIAL_PROJECTS_FOLD: ProjectsFold = { autoCollapsed: false, userExpanded: false }

/** A new fit of the chat on screen (null: no chat on screen, nothing needs the room). Pure. */
export function foldAfterFit(fold: ProjectsFold, fit: Pick<DockFit, "level" | "autoCollapseProjects"> | null): ProjectsFold {
  const autoCollapsed = !!fit?.autoCollapseProjects && !fold.userExpanded
  // The owner's choice lasts while the row is short; once it has room (or the dock closed) level B may fold again
  const userExpanded = fold.userExpanded && !!fit && fit.level !== "A"
  return autoCollapsed === fold.autoCollapsed && userExpanded === fold.userExpanded ? fold : { autoCollapsed, userExpanded }
}

/**
 * The saved open state of the list changed. While level B holds it folded the list looks closed, so a toggle that
 * closes it is the owner asking for it back: `reopen` puts the saved state back to open. Pure.
 */
export function foldAfterSidebarChange(
  fold: ProjectsFold,
  wasOpen: boolean,
  open: boolean,
): { fold: ProjectsFold; reopen: boolean } {
  if (wasOpen && !open && fold.autoCollapsed) return { fold: { autoCollapsed: false, userExpanded: true }, reopen: true }
  if (!open && (fold.autoCollapsed || fold.userExpanded)) return { fold: INITIAL_PROJECTS_FOLD, reopen: false }
  return { fold, reopen: false }
}

/** What `fitLayout` gets from the list. `shown`: the owner keeps it open in this view. Pure. */
export function projectsFitOptions(fold: ProjectsFold, shown: boolean, width: number): FitOptions {
  if (!shown) return {}
  return {
    projectsWidth: Math.max(0, Math.round(width)),
    projectsAutoCollapsed: fold.autoCollapsed,
    projectsUserExpanded: fold.userExpanded,
  }
}

export interface ProjectsAutoCollapseInput {
  /** `agentsSidebarOpenAtom`: the owner's own choice */
  sidebarOpen: boolean
  setSidebarOpen: (open: boolean) => void
  /** The list belongs to this view at all (workspace, not Settings or the Hub's compact navigation) */
  applicable: boolean
  width: number
}

/** Returns true while level B holds the list folded: render it closed, leave the saved state alone. */
export function useProjectsAutoCollapse({ sidebarOpen, setSidebarOpen, applicable, width }: ProjectsAutoCollapseInput): boolean {
  const [fold, setFold] = useState<ProjectsFold>(INITIAL_PROJECTS_FOLD)
  // Only level and fold: a new fit on every resize frame must not re-render the layout
  const fit = useAtomValue(chatDockFoldFitAtom)
  const setFitOptions = useSetAtom(dockProjectsFitOptionsAtom)
  const shown = applicable && sidebarOpen

  useEffect(() => {
    setFold((prev) => foldAfterFit(prev, applicable ? fit : null))
  }, [fit, applicable])

  const wasOpen = useRef(sidebarOpen)
  useEffect(() => {
    const prev = wasOpen.current
    wasOpen.current = sidebarOpen
    if (prev === sidebarOpen) return
    const next = foldAfterSidebarChange(fold, prev, sidebarOpen)
    if (next.fold !== fold) setFold(next.fold)
    if (next.reopen) setSidebarOpen(true)
  }, [sidebarOpen, fold, setSidebarOpen])

  useEffect(() => {
    setFitOptions(projectsFitOptions(fold, shown, width))
  }, [setFitOptions, fold, shown, width])
  useEffect(() => () => setFitOptions({}), [setFitOptions])

  return shown && fold.autoCollapsed
}
