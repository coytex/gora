import { atom } from "jotai"
import type { EntityAction } from "../dashboard/entity-actions"

/** Phone: the page's own toolbar actions (mode, comments, page options), published by the open page for the header «…» sheet. */
export const phonePageActionsAtom = atom<EntityAction[]>([])
