import { atom } from "jotai"

/** The day the «Аналитика» page shows; null → yesterday. Set by the Today «Вчера» block. */
export const analyticsDateAtom = atom<string | null>(null)
