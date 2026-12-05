import { useCallback } from "react"
import { useAtom, useSetAtom } from "jotai"
import { toast } from "sonner"
import { selectedAgentChatIdAtom, showNewChatFormAtom, desktopViewAtom, rootViewAtom } from "../agents/atoms"
import { useT } from "../../lib/i18n"
import { useOpenAgentChat } from "../gora-agents/use-agent-actions"

/**
 * Opens a chat of the projects workspace: claims it for this window (a chat lives in one window), releases the previous
 * one, closes Settings and the new-chat form. The same steps the old projects column took on a click.
 */
export function useOpenChat() {
  const t = useT()
  const [selectedChatId, setSelectedChatId] = useAtom(selectedAgentChatIdAtom)
  const setShowNewChatForm = useSetAtom(showNewChatFormAtom)
  const setDesktopView = useSetAtom(desktopViewAtom)
  const setRootView = useSetAtom(rootViewAtom)
  const openAgentChat = useOpenAgentChat()
  return useCallback(async (chatId: string) => {
    // A conversation with a system agent opens inside «Агенты», not in the Code workspace
    if (await openAgentChat(chatId)) return
    if (window.desktopApi?.claimChat) {
      const result = await window.desktopApi.claimChat(chatId)
      if (!result.ok) {
        toast.info(t("shell.sidebar.openElsewhere"), { description: t("shell.sidebar.switching"), duration: 3000 })
        await window.desktopApi.focusChatOwner(chatId)
        return
      }
      if (selectedChatId && selectedChatId !== chatId) await window.desktopApi.releaseChat(selectedChatId)
    }
    setSelectedChatId(chatId)
    setShowNewChatForm(false)
    setDesktopView(null)
    setRootView("workspace")
  }, [openAgentChat, selectedChatId, setSelectedChatId, setShowNewChatForm, setDesktopView, setRootView, t])
}
