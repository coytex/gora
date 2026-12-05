import { atom } from "jotai"

/**
 * A request to show Студия's connections when the section opens (Settings → «Инструменты агентов» → «Подключить в Студии»).
 * Студия reads it once and clears it.
 */
export const studioConnectionsRequestAtom = atom(false)
