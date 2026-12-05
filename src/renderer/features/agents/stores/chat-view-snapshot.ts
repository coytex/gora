export type ChatViewSnapshot = {
  chatId: string | null; activeSubChatId: string | null; openSubChatIds: string[];
  pinnedSubChatIds: string[]; splitPaneIds: string[];
}
/** Each mounted view retains its own tabs when the shared navigation store changes owner. */
export function createChatViewSnapshot(chatId: string) {
  let snapshot: ChatViewSnapshot = { chatId, activeSubChatId: null, openSubChatIds: [], pinnedSubChatIds: [], splitPaneIds: [] }
  return (state: ChatViewSnapshot): ChatViewSnapshot => {
    if (state.chatId !== chatId) return snapshot
    if (snapshot.activeSubChatId !== state.activeSubChatId || snapshot.openSubChatIds !== state.openSubChatIds || snapshot.pinnedSubChatIds !== state.pinnedSubChatIds || snapshot.splitPaneIds !== state.splitPaneIds) {
      snapshot = { chatId, activeSubChatId: state.activeSubChatId, openSubChatIds: state.openSubChatIds, pinnedSubChatIds: state.pinnedSubChatIds, splitPaneIds: state.splitPaneIds }
    }
    return snapshot
  }
}
