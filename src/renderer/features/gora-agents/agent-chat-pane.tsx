import { useEffect, useLayoutEffect, useRef } from "react"
import { useAtom } from "jotai"
import { toast } from "sonner"
import { trpc } from "../../lib/trpc"
import { agentsViewAtom } from "../agents/atoms"
import { ChatView } from "../agents/main/active-chat"
import { ChatOpenSkeleton } from "../agents/ui/chat-open-skeleton"
import { useChatViewVisible } from "../agents/context/chat-view-visibility"
import { useChatMeta } from "../agents/lib/chat-meta"
import { useAgentSubChatStore } from "../agents/stores/sub-chat-store"
import type { GoraAgentView } from "../../../shared/gora-agents"

/**
 * The conversation with the selected agent, inside «Агенты» (the right pane): the same chat view as the Hub's, with the
 * agent's own header, never the Code workspace. The conversation last open for the agent is kept; with none (or one that
 * was put away) the agent's latest is opened, else a new one is made.
 */
export function AgentChatPane({ agent }: { agent: GoraAgentView }) {
  const [view, setView] = useAtom(agentsViewAtom)
  const visible = useChatViewVisible()
  const remembered = view.chatByAgent[agent.id] ?? null
  const chats = trpc.goraAgents.listChats.useQuery({ id: agent.id, archived: false, keep: remembered ?? undefined })
  const open = trpc.goraAgents.openChat.useMutation({
    onSuccess: (conversation) => setView((current) => ({ ...current, chatByAgent: { ...current.chatByAgent, [agent.id]: conversation.chatId } })),
    onError: (error) => toast.error(error.message),
  })
  const asked = useRef<string | null>(null)
  // The remembered conversation is kept while the list loads; once it is listed without it (put away or deleted elsewhere), another is opened.
  const listed = chats.data ? chats.data.some((chat) => chat.id === remembered) : null
  const chatId = remembered && listed !== false ? remembered : null
  useEffect(() => {
    if (chatId || !chats.isSuccess || open.isPending || asked.current === `${agent.id}:${remembered}`) return
    asked.current = `${agent.id}:${remembered}`
    open.mutate({ id: agent.id })
  }, [agent.id, chatId, chats.isSuccess, open, remembered])

  const meta = useChatMeta(chatId)
  const subChats = meta.data?.subChats ?? []
  const subChatId = [...subChats].sort((a, b) => +new Date(b.createdAt ?? 0) - +new Date(a.createdAt ?? 0))[0]?.id ?? null

  const setChatId = useAgentSubChatStore((state) => state.setChatId)
  const addToOpenSubChats = useAgentSubChatStore((state) => state.addToOpenSubChats)
  const setActiveSubChat = useAgentSubChatStore((state) => state.setActiveSubChat)
  // The shared sub-chat store belongs to the visible chat view only.
  useLayoutEffect(() => {
    if (!visible || !chatId) return
    const store = useAgentSubChatStore.getState()
    if (store.chatId !== chatId) setChatId(chatId)
    if (subChatId && useAgentSubChatStore.getState().activeSubChatId !== subChatId) {
      addToOpenSubChats(subChatId)
      setActiveSubChat(subChatId)
    }
  }, [visible, chatId, subChatId, setChatId, addToOpenSubChats, setActiveSubChat])

  if (!chatId) return <ChatOpenSkeleton withHeader />
  return (
    <div className="relative h-full min-h-0" data-testid="agent-chat-pane">
      <ChatView key={chatId} chatId={chatId} isSidebarOpen={false} onToggleSidebar={() => {}} agentMode />
    </div>
  )
}
