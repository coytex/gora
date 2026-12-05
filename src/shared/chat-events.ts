/** A sub-chat's transcript changed, whoever wrote it. Metadata only: clients refetch what they show. */
export const CHAT_MESSAGES_CHANGED_CHANNEL = "chat:messages-changed"
export interface ChatMessagesChangedPayload {
  subChatId: string
  chatId: string
  revision: number
  at: number
}
