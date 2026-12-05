"use client"

import { memo, useCallback, useRef } from "react"
import { BackgroundTasksTab } from "../../background-tasks/background-tasks-body"
import { useChatContent } from "./tab-state"
import { useFocusOnRequest } from "./use-focus-on-request"

export { BackgroundTasksActions, BackgroundTasksBody } from "../../background-tasks/background-tasks-body"

/**
 * «Фоновые задачи»: the list of the chat's background work. A task card in the chat opens this tab with that task
 * (`tasks.selectedTaskId` of the dock's chat record): its row is highlighted and expanded.
 */
export const TasksTab = memo(function TasksTab({ chatId }: { chatId: string }) {
  const rootRef = useRef<HTMLDivElement>(null)
  useFocusOnRequest("tasks", rootRef, { chatId })
  const [content, update] = useChatContent(chatId)
  // Opening a row shows that helper in this tab; back clears the selection and the list is there again
  const select = useCallback(
    (id: string | null) => update((prev) => (
      (prev.tasks?.selectedTaskId ?? null) === id ? prev : { ...prev, tasks: { ...prev.tasks, selectedTaskId: id } }
    )),
    [update],
  )
  return (
    <div ref={rootRef} tabIndex={-1} className="h-full min-h-0 outline-none">
      <BackgroundTasksTab chatId={chatId} selectedTaskId={content.tasks?.selectedTaskId ?? null} onSelect={select} />
    </div>
  )
})
