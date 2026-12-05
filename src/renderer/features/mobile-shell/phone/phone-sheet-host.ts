import { atom, useAtomValue } from "jotai"
import { appStore } from "../../../lib/jotai-store"

/** The registered sheets that are open (`openPhoneSheet`); the shell's SheetHost renders them. */
export interface OpenPhoneSheet { key: number; id: string; params: Record<string, unknown> }
export const openPhoneSheetsAtom = atom<OpenPhoneSheet[]>([])
let keySeq = 0

/** Opens a registered sheet (registerPhoneSheet). Returns a function that closes it. */
export function openPhoneSheet(id: string, params: Record<string, unknown> = {}): () => void {
  const key = ++keySeq
  appStore.set(openPhoneSheetsAtom, (list) => [...list, { key, id, params }])
  return () => closePhoneSheet(key)
}
export function closePhoneSheet(key: number) {
  appStore.set(openPhoneSheetsAtom, (list) => list.filter((s) => s.key !== key))
}
export const useOpenPhoneSheets = () => useAtomValue(openPhoneSheetsAtom)
