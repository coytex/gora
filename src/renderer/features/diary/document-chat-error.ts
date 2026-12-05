import { translate } from "../../lib/i18n"

/** Turn validation errors into a useful message without showing raw Zod payloads. */
export function documentChatErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : translate("notesEditor.chatError.sendFailed")
  if (message.includes("Selection is outside the document snapshot")) {
    return translate("notesEditor.chatError.staleSelection")
  }
  return message
}
