import { createContext, useContext } from "react"

/**
 * False while a ChatView is mounted but hidden (e.g. the Hub chat kept alive
 * behind the workspace view). Only the visible ChatView may drive the shared
 * sub-chat store, otherwise two ChatViews overwrite each other's active tab.
 */
export const ChatViewVisibilityContext = createContext(true)

export function useChatViewVisible(): boolean {
  return useContext(ChatViewVisibilityContext)
}
