/**
 * The renderer's side of taking messages out of a chat (server: main/lib/chat-history). The buttons (a message's
 * hover actions, the header's «Очистить чат», the undo toast) call the functions here; the chat view that shows the
 * sub-chat listens and patches its messages, so none of the buttons needs the Chat object.
 */
import { toast } from "sonner"
import { translate } from "../../../lib/i18n"
import { trpcClient } from "../../../lib/trpc"

export interface HistoryPatch {
  /** Ids no longer in the transcript. */
  removedIds: string[]
  /** Messages whose metadata changed (the context mark, dropped resume anchors). */
  updated: Array<{ id: string; metadata: Record<string, unknown> }>
  revision: number
}

export type HistoryEvent = { kind: "patch"; patch: HistoryPatch } | { kind: "reload" }

/** How long the toast offers «Отменить» (the server keeps the removed messages a little longer). */
export const UNDO_TOAST_MS = 10_000

const listeners = new Map<string, Set<(event: HistoryEvent) => void>>()

export function onChatHistoryEvent(subChatId: string, listener: (event: HistoryEvent) => void): () => void {
  let set = listeners.get(subChatId)
  if (!set) listeners.set(subChatId, (set = new Set()))
  set.add(listener)
  return () => {
    set!.delete(listener)
    if (set!.size === 0) listeners.delete(subChatId)
  }
}

function emit(subChatId: string, event: HistoryEvent): void {
  for (const listener of [...(listeners.get(subChatId) ?? [])]) listener(event)
}

/** Apply a patch to a message list: drop the removed ones, replace the metadata of the changed ones. */
export function applyHistoryPatch<T extends { id?: string; metadata?: unknown }>(messages: readonly T[], patch: Pick<HistoryPatch, "removedIds" | "updated">): T[] {
  const gone = new Set(patch.removedIds)
  const changed = new Map(patch.updated.map((entry) => [entry.id, entry.metadata]))
  return messages
    .filter((message) => !(message.id && gone.has(message.id)))
    .map((message) => (message.id && changed.has(message.id) ? { ...message, metadata: changed.get(message.id) } : message))
}

type Undo = { token: string; kind: "delete" | "restart"; expiresAt: number }
type Outcome = HistoryPatch & { undo?: Undo }

function messageOf(error: unknown): string {
  const text = error instanceof Error ? error.message : ""
  return text || translate("chat.history.failed")
}

async function perform(subChatId: string, call: () => Promise<Outcome>): Promise<boolean> {
  try {
    const outcome = await call()
    emit(subChatId, { kind: "patch", patch: outcome })
    if (outcome.undo) offerUndo(subChatId, outcome.undo)
    return true
  } catch (error) {
    toast.error(messageOf(error))
    return false
  }
}

function offerUndo(subChatId: string, undo: Undo): void {
  const id = toast(translate(undo.kind === "restart" ? "chat.history.startedOver" : "chat.history.deleted"), {
    duration: UNDO_TOAST_MS,
    action: {
      label: translate("chat.history.undo"),
      onClick: () => {
        toast.dismiss(id)
        void undoHistoryChange(subChatId, undo.token)
      },
    },
  })
}

export async function undoHistoryChange(subChatId: string, token: string): Promise<boolean> {
  try {
    await trpcClient.chats.undoHistoryChange.mutate({ token })
    // Messages came back at their places: the view loads the transcript again.
    emit(subChatId, { kind: "reload" })
    toast.success(translate("chat.history.restored"), { duration: 2000 })
    return true
  } catch (error) {
    toast.error(messageOf(error))
    return false
  }
}

export function deleteMessage(subChatId: string, messageId: string, scope: "message" | "pair"): Promise<boolean> {
  return perform(subChatId, () => trpcClient.chats.deleteMessages.mutate({ subChatId, messageIds: [messageId], scope }))
}

export function setMessageInContext(subChatId: string, messageId: string, inContext: boolean): Promise<boolean> {
  return perform(subChatId, () => trpcClient.chats.setMessagesInContext.mutate({ subChatId, messageIds: [messageId], inContext }))
}

export function clearChatHistory(subChatId: string, mode: "restart" | "delete"): Promise<boolean> {
  return perform(subChatId, () => trpcClient.chats.clearHistory.mutate({ subChatId, mode }))
}
