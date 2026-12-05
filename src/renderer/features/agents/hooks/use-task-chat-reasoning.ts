import { useEffect } from "react"
import { useTaskForChat } from "../../project-orchestrator/task-for-chat"
import { taskChatSelection } from "../../../../shared/task-effort"
import { setTaskChatReasoning } from "../lib/chat-reasoning"

/**
 * A project task's chat starts from the task's own effort: the composer shows
 * it and a message typed there runs at it, as the task's own turns do, until
 * the owner picks another level for this chat. Any other chat: nothing.
 */
export function useTaskChatReasoning(chatId: string | null | undefined, subChatId: string, provider: string): void {
  const task = useTaskForChat(chatId, { staleTime: 30_000 }).data
  const selection = taskChatSelection(task, subChatId, provider)
  const level = selection?.level ?? null
  const ultra = selection?.ultra === true
  const has = Boolean(selection)
  useEffect(() => {
    setTaskChatReasoning(subChatId, provider, has ? { level, ultra } : null)
  }, [subChatId, provider, has, level, ultra])
}
