/**
 * The Hub chat the last run opened, per profile (profile-namespaced localStorage, like the Hub's tab selection):
 * its draft scope and chat id. The Hub then opens at once from its stored transcript instead of waiting for
 * `diary.draftScope` and `chats.ensureMain`, which are still asked in the background and win if they differ.
 */
export type HubOpenMemory = { scope: string; chatId: string }
type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">
const KEY = "gora:hub-open"

export function readHubOpenMemory(storage: Storage): HubOpenMemory | null {
  try {
    const value = JSON.parse(storage.getItem(KEY) ?? "null")
    return value && typeof value.scope === "string" && value.scope && typeof value.chatId === "string" && value.chatId ? { scope: value.scope, chatId: value.chatId } : null
  } catch {
    return null
  }
}

export function rememberHubOpenMemory(storage: Storage, memory: HubOpenMemory): void {
  try {
    storage.setItem(KEY, JSON.stringify(memory))
  } catch {
    /* the Hub just opens the slow way next time */
  }
}

export function forgetHubOpenMemory(storage: Storage): void {
  try {
    storage.removeItem(KEY)
  } catch {
    /* nothing to forget */
  }
}
