import { agentChatStore } from "../stores/agent-chat-store"

/** Automatic initial-turn admission, shared by the viewer and its SDK test. */
export interface InitialTurnChat {
  messages: Array<{ id: string; role: string }>
  status: string
  regenerate: () => Promise<void>
}

/** Called only by this window's successful new-chat mutation. */
export function rememberCreatedInitialTurn(subChat: { id: string; messages?: unknown } | undefined): void {
  if (!subChat) return
  let messages: unknown
  try {
    messages = typeof subChat.messages === "string" ? JSON.parse(subChat.messages) : subChat.messages
  } catch {
    return
  }
  if (!Array.isArray(messages) || messages.length !== 1) return
  const first = messages[0]
  if (first?.role === "user" && typeof first.id === "string" && first.id.length > 0) {
    agentChatStore.setInitialMessageIntent(subChat.id, first.id)
  }
}

export function startInitialChatTurn(
  subChatId: string,
  chat: InitialTurnChat,
  streamId: string | null | undefined,
): boolean {
  if (chat.messages.length !== 1 || chat.status !== "ready") return false
  const first = chat.messages[0]
  if (first?.role !== "user" || !agentChatStore.consumeInitialMessageIntent(subChatId, first.id)) return false
  // An ACK may already carry a server-owned run; viewing it consumes the intent.
  if (streamId) return false
  void chat.regenerate()
  return true
}
