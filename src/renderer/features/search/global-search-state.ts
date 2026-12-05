import { atom } from "jotai"

/** The global search («Поиск по Gora») is open. The sidebar's search button and ⌘K set it. */
export const globalSearchOpenAtom = atom(false)
