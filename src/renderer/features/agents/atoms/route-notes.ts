/** Route notes the server returned for turns started in this window, by user message id (the stored copy is read after a reload). */
import { atom } from "jotai"
import type { RouteNoteData } from "../../../../shared/route-note"

export const routeNotesAtom = atom<Map<string, RouteNoteData>>(new Map())
