import { atom } from "jotai"

/**
 * Hand-offs between Calendar and Boards. The target view reads the atom when
 * it mounts (or when the atom changes), applies it and clears it.
 */

/** Open this board (and this task's editor) in «Доски». */
export const boardFocusAtom = atom<{ boardId: string; taskId?: string } | null>(null)

/** Show this local day (ms of any moment in it) in «Календарь». */
export const calendarFocusAtom = atom<{ day: number } | null>(null)
