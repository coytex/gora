/**
 * The fit of the chat row on screen, shared between the row (chat-docks writes it) and the layout (the hotkeys
 * manager, the projects list's level B). Kept apart from chat-docks so its readers do not pull in the tab bodies.
 */
import { atom } from "jotai"
import { selectAtom } from "jotai/utils"
import type { DockFit, FitOptions } from "./dock-model"

/**
 * What the projects list offers to level B (agents-layout writes it): its width, whether level B folded it now and
 * whether the owner brought it back with ⌘\ (then level C wins).
 */
export const dockProjectsFitOptionsAtom = atom<FitOptions>({})

/** The fit of the visible chat's work row (null while no chat is on screen): `autoCollapseProjects`, `narrowToggle`, zones. */
export const chatDockFitAtom = atom<DockFit | null>(null)

/** A chat's work row is on screen. Changes only when a chat appears or goes, not on every fit (resize frame). */
export const chatDockOnScreenAtom = atom((get) => get(chatDockFitAtom) !== null)

/** What the projects list needs from the fit. */
export type ChatDockFoldFit = Pick<DockFit, "level" | "autoCollapseProjects">

/** The level and fold of the fit; a new fit with the same level and fold keeps the same value (no re-render). */
export const chatDockFoldFitAtom = selectAtom(
  chatDockFitAtom,
  (fit): ChatDockFoldFit | null => (fit ? { level: fit.level, autoCollapseProjects: fit.autoCollapseProjects } : null),
  (a, b) => a === b || (!!a && !!b && a.level === b.level && a.autoCollapseProjects === b.autoCollapseProjects),
)
