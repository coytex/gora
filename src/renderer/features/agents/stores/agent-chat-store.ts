import type { Chat } from "@ai-sdk/react"
import { clearSubChatStatus, resetSubChatStatuses, setSubChatStatus, type StreamingStatus } from "./sub-chat-status"

/**
 * Simple module-level storage for Chat objects.
 * Lives outside React lifecycle so chats persist across component mount/unmount.
 */

const chats = new Map<string, Chat<any>>()
// Per Chat: stop mirroring its status into the sub-chat status atom.
const statusSubscriptions = new Map<string, () => void>()

/** Mirror the Chat's own status into the one sub-chat status atom (derived, never hand-synced). */
function trackStatus(id: string, chat: Chat<any>, parentChatId: string): void {
  statusSubscriptions.get(id)?.()
  setSubChatStatus(id, chat.status as StreamingStatus, parentChatId)
  const register = (chat as any)["~registerStatusCallback"] as ((onChange: () => void) => () => void) | undefined
  if (typeof register !== "function") return
  statusSubscriptions.set(
    id,
    register.call(chat, () => setSubChatStatus(id, chat.status as StreamingStatus)),
  )
}

function untrackStatus(id: string): void {
  statusSubscriptions.get(id)?.()
  statusSubscriptions.delete(id)
  clearSubChatStatus(id)
}

function untrackAllStatuses(): void {
  for (const unsubscribe of statusSubscriptions.values()) unsubscribe()
  statusSubscriptions.clear()
  resetSubChatStatuses()
}
const streamIds = new Map<string, string | null>()
const parentChatIds = new Map<string, string>() // subChatId → parentChatId (stored at creation time)
const manuallyAborted = new Map<string, boolean>() // Track if chat was manually stopped

/**
 * Durable-run viewer state (server-runtime S13). Both maps hold state this
 * window built in memory, so they are profile-scoped by construction: a
 * process shows one profile, and `detachAll()` (profile change) drops them.
 *
 * - `runCursors`: subChatId → the newest run event `seq` applied to the Chat
 *   this window holds for that sub-chat. A re-attach after a dropped
 *   connection asks for `afterSeq = seq` and ignores anything at or below it.
 * - `pendingClientMessageIds`: subChatId → (user message id → clientMessageId
 *   of the attempt whose outcome this window has not seen). A retry after a
 *   lost ack reuses the id, so the runtime returns the same run instead of
 *   executing twice; the entry is cleared once the run's terminal event
 *   arrives, so an explicit resend afterwards starts a new run.
 */
export interface RunCursor {
  runId: string
  seq: number
}
const runCursors = new Map<string, RunCursor>()
const pendingClientMessageIds = new Map<string, Map<string, string>>()
// Created by this window's new-chat ACK only; hydrated history is not send intent.
const initialMessageIntents = new Map<string, string>()

export const agentChatStore = {
  get: (id: string) => chats.get(id),

  keys: () => Array.from(chats.keys()),

  set: (id: string, chat: Chat<any>, parentChatId: string) => {
    chats.set(id, chat)
    parentChatIds.set(id, parentChatId)
    trackStatus(id, chat, parentChatId)
  },

  has: (id: string) => chats.has(id),

  delete: (id: string) => {
    const chat = chats.get(id) as any
    chat?.transport?.cleanup?.()
    untrackStatus(id)
    chats.delete(id)
    streamIds.delete(id)
    parentChatIds.delete(id)
    manuallyAborted.delete(id)
    runCursors.delete(id)
    pendingClientMessageIds.delete(id)
    initialMessageIntents.delete(id)
  },

  // Get the ORIGINAL parentChatId that was set when the Chat was created
  getParentChatId: (subChatId: string) => parentChatIds.get(subChatId),

  getStreamId: (id: string) => streamIds.get(id),
  setStreamId: (id: string, streamId: string | null) => {
    streamIds.set(id, streamId)
  },

  setInitialMessageIntent: (id: string, messageId: string) => {
    initialMessageIntents.set(id, messageId)
  },
  hasInitialMessageIntent: (id: string, messageId: string | undefined) =>
    messageId !== undefined && initialMessageIntents.get(id) === messageId,
  consumeInitialMessageIntent: (id: string, messageId: string) => {
    if (typeof messageId !== "string" || !messageId || initialMessageIntents.get(id) !== messageId) return false
    initialMessageIntents.delete(id)
    return true
  },

  // Track manual abort to prevent completion sound
  setManuallyAborted: (id: string, aborted: boolean) => {
    manuallyAborted.set(id, aborted)
  },
  wasManuallyAborted: (id: string) => manuallyAborted.get(id) ?? false,
  clearManuallyAborted: (id: string) => {
    manuallyAborted.delete(id)
  },

  // Last run event applied to this window's Chat for a sub-chat (S13).
  getRunCursor: (id: string): RunCursor | undefined => runCursors.get(id),
  setRunCursor: (id: string, runId: string, seq: number) => {
    const current = runCursors.get(id)
    if (current && current.runId === runId && current.seq >= seq) return
    runCursors.set(id, { runId, seq })
  },
  clearRunCursor: (id: string) => {
    runCursors.delete(id)
  },

  // clientMessageId of an attempt whose outcome this window has not seen (S13).
  getPendingClientMessageId: (id: string, messageId: string): string | undefined =>
    pendingClientMessageIds.get(id)?.get(messageId),
  setPendingClientMessageId: (id: string, messageId: string, clientMessageId: string) => {
    let perSubChat = pendingClientMessageIds.get(id)
    if (!perSubChat) {
      perSubChat = new Map()
      pendingClientMessageIds.set(id, perSubChat)
    }
    perSubChat.set(messageId, clientMessageId)
  },
  clearPendingClientMessageId: (id: string, messageId: string) => {
    const perSubChat = pendingClientMessageIds.get(id)
    if (!perSubChat) return
    perSubChat.delete(messageId)
    if (perSubChat.size === 0) pendingClientMessageIds.delete(id)
  },

  clear: () => {
    for (const chat of chats.values()) {
      ;(chat as any)?.transport?.cleanup?.()
    }
    untrackAllStatuses()
    chats.clear()
    streamIds.clear()
    parentChatIds.clear()
    manuallyAborted.clear()
    runCursors.clear()
    pendingClientMessageIds.clear()
    initialMessageIntents.clear()
  },

  /**
   * Forget every Chat WITHOUT running transport cleanup. `cleanup()` asks the
   * main process to tear down the provider session, which would cancel a run
   * the server owns; on a runtime-target change this renderer only stops
   * viewing (server-runtime S10).
   */
  detachAll: () => {
    untrackAllStatuses()
    chats.clear()
    streamIds.clear()
    parentChatIds.clear()
    manuallyAborted.clear()
    runCursors.clear()
    pendingClientMessageIds.clear()
    initialMessageIntents.clear()
  },
}
