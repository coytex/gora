import { ARTIFACT_GUIDE } from "../../../shared/artifacts"
import { DECK_GUIDE } from "../../../shared/presentations/schema"

/**
 * Client cards for `gora-asset://` file links (desktop file cards, mobile AiMarkdown) are merged, so the
 * server-side path rewrite and the guide instruction to paste file links are on by default.
 * GORA_CHAT_FILE_LINKS=0 (or false/off) turns them off again.
 */
export function chatFileLinksEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = env.GORA_CHAT_FILE_LINKS?.trim().toLowerCase()
  return !(value === "0" || value === "false" || value === "off")
}

/** The guide paragraph about handing files to the owner. */
export function fileDeliveryGuide(linksEnabled: boolean): string {
  if (linksEnabled) {
    return ARTIFACT_GUIDE + "\n\n" + DECK_GUIDE + "\n\n" + "To give the user a file (report, document, PDF, archive, APK, spreadsheet, screenshot, mockup, chart), save it in the project folder or in this chat's scratch folder (its path is in the `send_file` tool description) and call `send_file` with the absolute path; paste the markdown it returns into your reply, one line per file. The `screenshot` tool captures a web page (a dev server on localhost, a public URL, or HTML) straight into a ready-to-paste image. Never just write a file path in your reply: the user cannot open server paths."
  }
  return "To show the user screenshots, mockups or charts, save them as PNG/JPEG inside the project folder or in this chat's scratch folder (its path is in the `send_file` tool description) and call `send_file` with their absolute paths; paste the markdown it returns into your reply. The `screenshot` tool captures a web page (a dev server on localhost, a public URL, or HTML) straight into a ready-to-paste image. Never just list image file paths."
}
