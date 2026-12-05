import { createContext, useContext } from "react"

/** True inside the Hub (main) chat. Project chats leave it false. */
export const HubChatContext = createContext(false)

export function useIsHubChat(): boolean {
  return useContext(HubChatContext)
}
