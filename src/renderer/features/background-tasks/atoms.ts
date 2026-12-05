import { atom } from "jotai"
import { atomFamily, atomWithStorage } from "jotai/utils"

/** «Очистить завершённые»: per chat, finished items up to this time are hidden; nothing is deleted. */
const hiddenBeforeStorageAtom = atomWithStorage<Record<string, number>>(
  "backgroundTasks:hiddenBefore",
  {},
  undefined,
  { getOnInit: true },
)

export const backgroundTasksHiddenBeforeAtomFamily = atomFamily((chatId: string) =>
  atom(
    (get) => get(hiddenBeforeStorageAtom)[chatId] ?? null,
    (get, set, hiddenBeforeAt: number) => {
      set(hiddenBeforeStorageAtom, { ...get(hiddenBeforeStorageAtom), [chatId]: hiddenBeforeAt })
    },
  ),
)
