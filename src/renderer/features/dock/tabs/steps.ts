import { useMemo } from "react"
import { useAtomValue } from "jotai"
import { currentTaskToolsAtomFamily, currentTodosAtomFamily } from "../../agents/atoms"
import { mergeSteps, type StepItem } from "./steps-model"

export * from "./steps-model"

/** The active sub-chat's steps (task tools merged over the todo list). */
export function useSteps(subChatId: string | null): StepItem[] {
  const key = subChatId || "default"
  const todosAtom = useMemo(() => currentTodosAtomFamily(key), [key])
  const toolsAtom = useMemo(() => currentTaskToolsAtomFamily(key), [key])
  const legacy = useAtomValue(todosAtom).todos
  const tasks = useAtomValue(toolsAtom).tasks
  return useMemo(() => mergeSteps(legacy, tasks), [legacy, tasks])
}
