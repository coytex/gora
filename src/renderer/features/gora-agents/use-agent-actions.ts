import { useCallback } from "react"
import { useSetAtom } from "jotai"
import { toast } from "sonner"
import { trpc } from "../../lib/trpc"
import { agentsViewAtom, dashboardSectionAtom, rootViewAtom, desktopViewAtom } from "../agents/atoms"

/**
 * What the owner does with an agent's conversations from anywhere: open one (it opens inside «Агенты», never in Code),
 * start a new one, open the editor. All of it writes `agentsViewAtom`; the page reads it.
 */
export function useAgentActions() {
  const setRootView = useSetAtom(rootViewAtom)
  const setSection = useSetAtom(dashboardSectionAtom)
  const setDesktopView = useSetAtom(desktopViewAtom)
  const setView = useSetAtom(agentsViewAtom)
  const openChatMutation = trpc.goraAgents.openChat.useMutation()
  const utils = trpc.useUtils()
  const show = useCallback(() => {
    setDesktopView(null)
    setRootView("dashboard")
    setSection("agents")
  }, [setDesktopView, setRootView, setSection])
  const select = useCallback((next: { agentId: string; pane?: "chat" | "edit"; chatId?: string }) => {
    setView((view) => ({
      agentId: next.agentId,
      pane: next.pane ?? "chat",
      chatByAgent: next.chatId ? { ...view.chatByAgent, [next.agentId]: next.chatId } : view.chatByAgent,
    }))
  }, [setView])
  const openConversation = useCallback((agentId: string, chatId: string) => {
    select({ agentId, chatId })
    show()
  }, [select, show])
  const openSettings = useCallback((agentId: string) => {
    select({ agentId, pane: "edit" })
    show()
  }, [select, show])
  const newConversation = useCallback(async (agentId: string) => {
    try {
      const conversation = await openChatMutation.mutateAsync({ id: agentId, fresh: true })
      void utils.goraAgents.listChats.invalidate()
      select({ agentId, chatId: conversation.chatId })
      show()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }, [openChatMutation, select, show, utils])
  return { openConversation, openSettings, newConversation, pending: openChatMutation.isPending }
}

/** Opens a conversation with an agent by chat id (a deep link, a notification, Today): inside «Агенты». False when the chat is not one. */
export function useOpenAgentChat() {
  const { openConversation } = useAgentActions()
  const utils = trpc.useUtils()
  return useCallback(async (chatId: string): Promise<boolean> => {
    const chat = await utils.chats.getMeta.fetch({ chatId }).catch(() => null)
    if (chat?.kind !== "agent" || !chat.agentId) return false
    openConversation(chat.agentId, chatId)
    return true
  }, [utils, openConversation])
}
