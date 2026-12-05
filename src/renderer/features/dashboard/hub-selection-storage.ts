export type HubSelection = { chatId: string; subChatId: string }
type Storage = Pick<globalThis.Storage, "getItem" | "setItem">
const key = (scope: string) => `gora:hub-selection:${scope}`
export function readHubSelection(storage: Storage, scope: string): HubSelection | null {
  try {
    const value = JSON.parse(storage.getItem(key(scope)) ?? "null")
    return value && typeof value.chatId === "string" && typeof value.subChatId === "string" ? value : null
  } catch { return null }
}
export function rememberHubSelection(storage: Storage, scope: string, hubChatId: string, state: {chatId: string | null; activeSubChatId: string | null}) {
  if (state.chatId !== hubChatId || !state.activeSubChatId) return
  try { storage.setItem(key(scope), JSON.stringify({chatId:hubChatId,subChatId:state.activeSubChatId})) } catch { /* In-memory selection still works if storage is unavailable. */ }
}
