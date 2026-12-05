import type { ReasoningSelection } from "../../../shared/model-config"
import { taskChatSelection } from "../../../shared/task-effort"
import { getTaskByChat } from "./repository"

/**
 * The stored effort of the project task this chat belongs to, as the turn's
 * selection when the turn names none (the owner typed into the task chat, a
 * client that sends no level). The runner's own turns pass the effort
 * themselves. Undefined for any other chat, another sub-chat or provider.
 */
export function taskChatReasoning(chatId: string, subChatId: string, provider: string): ReasoningSelection | undefined {
  try {
    return taskChatSelection(getTaskByChat(chatId), subChatId, provider)
  } catch {
    return undefined
  }
}
