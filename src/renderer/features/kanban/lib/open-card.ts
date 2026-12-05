/**
 * What a click (or Enter) on a board card does: open that card's chat right away, from every column. A draft card
 * opens its draft in the new-chat form. Both leave the board itself, otherwise the chat is selected behind it.
 */
export interface BoardCardTarget {
  id: string
  chatId: string
  isDraft?: boolean
}

export interface OpenBoardCardDeps {
  openChat: (chatId: string) => void
  openDraft: (draftId: string) => void
}

export function openBoardCard(card: BoardCardTarget, deps: OpenBoardCardDeps): void {
  if (card.isDraft) deps.openDraft(card.id)
  else deps.openChat(card.chatId)
}
