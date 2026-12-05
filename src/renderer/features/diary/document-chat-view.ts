import { translate } from "../../lib/i18n"
import type { DocumentContext } from "../../../shared/document-context"

export type DocumentChatBoundContext = Pick<DocumentContext, "entryId" | "title">

export function documentChatContextTitle(currentTitle: string | undefined, busy: boolean, context: DocumentChatBoundContext | null): string {
  if (busy) return context ? context.entryId ? context.title || translate("notesEditor.shared.untitled") : translate("notesEditor.chatView.allNotes") : translate("notesEditor.chatView.preparing")
  return currentTitle || translate("notesEditor.chatView.allNotes")
}

export function isTranscriptAtEnd(view: Pick<HTMLElement, "scrollHeight" | "scrollTop" | "clientHeight">): boolean {
  return view.scrollHeight - view.scrollTop - view.clientHeight < 60
}
