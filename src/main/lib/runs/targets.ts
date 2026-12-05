/**
 * Which kind of chat a durable run belongs to (plan §5.1 `runs.target`).
 * Shared by the Claude, Codex, ACP and OpenAI-compatible engines; the
 * subagent service passes its own target explicitly.
 *
 * A task chat is an ordinary `workspace` chat, so the chat kind alone cannot
 * tell it apart: the `project_tasks` row (taskChatId) is what makes a turn a
 * `project-task` run, whoever started it (the runner or `runs.start`).
 */
import { and, eq } from "drizzle-orm"
import { chats, getDatabase, projectTasks, subChats } from "../db"
import { isDocumentChat } from "../life/document-chat"
import { isHubChat } from "../life/mcp-server"
import { CHAT_KIND_PROJECT, isProjectTaskProvider } from "../project-orchestrator/types"
import { effortAfterEngineSwitch } from "../project-orchestrator/repository"
import type { RunTarget } from "./registry"
import { isStorableSubChatProvider } from "./sub-chat-engine"

function findTaskForChat(chatId: string): { id: string; taskSubChatId: string | null; provider: string; model: string | null; effort: string | null } | null {
  try {
    return getDatabase()
      .select({
        id: projectTasks.id,
        taskSubChatId: projectTasks.taskSubChatId,
        provider: projectTasks.provider,
        model: projectTasks.model,
        effort: projectTasks.effort,
      })
      .from(projectTasks)
      .where(eq(projectTasks.taskChatId, chatId))
      .get() ?? null
  } catch {
    return null
  }
}

export function resolveChatRunTarget(chatId: string): RunTarget {
  if (isDocumentChat(chatId)) return "document"
  if (isHubChat(chatId)) return "hub"
  if (findTaskForChat(chatId)) return "project-task"
  return "workspace"
}

/**
 * Persist the engine of an accepted turn on its task chat: the sub-chat and,
 * for the task's own sub-chat, the `project_tasks` row — so the next runner
 * turn and the task header follow the engine that actually ran. A turn
 * without an explicit model keeps the stored model unless the provider
 * changed. No-op outside task chats and for non-task providers.
 */
export function recordTaskTurnEngine(input: {
  chatId: string
  subChatId: string
  provider: string
  model?: string | null
}): void {
  if (!isProjectTaskProvider(input.provider)) return
  const task = findTaskForChat(input.chatId)
  if (!task) return
  try {
    const db = getDatabase()
    writeSubChatEngine(input)
    if (task.taskSubChatId !== null && task.taskSubChatId !== input.subChatId) return
    const model = input.model ?? (task.provider === input.provider ? task.model : null)
    // updatedAt stays: execution-state reads it as completion evidence.
    if (task.provider !== input.provider || task.model !== model) {
      // The level never outlives the engine it was chosen for (the runner passes `project_tasks.effort` to the next turn).
      const effort = effortAfterEngineSwitch({ provider: task.provider, model: task.model, effort: task.effort }, { provider: input.provider, model })
      db.update(projectTasks)
        .set({ provider: input.provider, model, effort })
        .where(eq(projectTasks.id, task.id))
        .run()
    }
  } catch (error) {
    console.warn("[runs] could not record task turn engine:", error)
  }
}

/**
 * Store the turn's engine on the sub-chat: an explicit model wins; without
 * one the stored model stays unless the provider changed. `onlyIf` sees the
 * stored row and the chat kind and can skip the write.
 */
function writeSubChatEngine(
  input: { chatId: string; subChatId: string; provider: string; model?: string | null },
  onlyIf?: (row: { provider: string | null; kind: string | null }) => boolean,
): void {
  const db = getDatabase()
  const subChat = db
    .select({ provider: subChats.provider, model: subChats.model, kind: chats.kind })
    .from(subChats)
    .innerJoin(chats, eq(chats.id, subChats.chatId))
    .where(and(eq(subChats.id, input.subChatId), eq(subChats.chatId, input.chatId)))
    .get()
  if (!subChat || (onlyIf && !onlyIf(subChat))) return
  const model = input.model ?? (subChat.provider === input.provider ? subChat.model : null)
  if (subChat.provider !== input.provider || subChat.model !== model) {
    db.update(subChats)
      .set({ provider: input.provider, model })
      .where(eq(subChats.id, input.subChatId))
      .run()
  }
}

/**
 * Persist the engine of an accepted turn outside task chats, so the stored
 * provider/model follow what the user actually sends with: the composer label
 * shows the model that answers, and a project main chat's own turns
 * ("[Task update]" wake-ups) and new tasks use it. Applies to project main
 * chats and to sub-chats that already store an engine; the others keep
 * reading it from their messages.
 */
export function recordSubChatTurnEngine(input: {
  chatId: string
  subChatId: string
  provider: string
  model?: string | null
}): void {
  if (!isStorableSubChatProvider(input.provider)) return
  try {
    writeSubChatEngine(input, (row) => row.kind === CHAT_KIND_PROJECT || row.provider !== null)
  } catch (error) {
    console.warn("[runs] could not record sub-chat turn engine:", error)
  }
}
