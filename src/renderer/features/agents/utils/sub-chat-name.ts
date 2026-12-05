import { translate } from "../../../lib/i18n"

/** Name new sub-chats are stored with until auto-rename (also written by the sidebar and the server). */
const STORED_DEFAULT_NAME = "New Chat"

/** Display name of a sub-chat: an empty or default stored name reads «Новый чат». */
export function subChatDisplayName(name: string | null | undefined): string {
  const trimmed = name?.trim()
  return !trimmed || trimmed === STORED_DEFAULT_NAME ? translate("chat.header.newChat") : trimmed
}
