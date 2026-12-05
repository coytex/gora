import { atomWithStorage } from "jotai/utils"

export type BoardGrouping = "status" | "project"

/** How the task board groups its cards, remembered per device. */
export const boardGroupingAtom = atomWithStorage<BoardGrouping>("gora:board-grouping", "status", undefined, { getOnInit: true })
