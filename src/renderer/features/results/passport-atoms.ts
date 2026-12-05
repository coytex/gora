import { atom } from "jotai"

/** The project whose «Паспорт» dialog is open (null: closed). */
export const passportDialogProjectIdAtom = atom<string | null>(null)

/** The result card the owner asked for (the board's «Результат» link): the feed scrolls to it and marks it, then clears this. */
export const focusedResultCardAtom = atom<string | null>(null)
