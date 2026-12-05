import { atom } from "jotai"

/** The project whose quick settings panel is open (null = closed). The sidebar's row menu and the header switcher set it. */
export const projectQuickSettingsAtom = atom<string | null>(null)
