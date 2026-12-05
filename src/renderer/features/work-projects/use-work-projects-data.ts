/**
 * The data of «Рабочие проекты» and the chat switcher, read the way the old sidebar read it: the projects overview,
 * the chat list, the waiting plans, questions and results, and the chats an agent is running in. The queries are
 * the sidebar's own, so they share its cache.
 */
import { useAtomValue } from "jotai"
import { useEffect, useMemo, useState } from "react"
import { trpc } from "../../lib/trpc"
import { CHAT_STATES_QUERY_OPTIONS } from "../results/chat-states-query"
import { useT } from "../../lib/i18n"
import { loadingSubChatsAtom, pendingUserQuestionsAtom } from "../agents/atoms"
import { OPEN_SUB_CHATS_CHANGE_EVENT, readOpenSubChatIds } from "../agents/stores/sub-chat-store"
import type { SidebarChat } from "../project-orchestrator/project-chat-row"
import { buildWorkProjects, type ChatAttention, type WpProject } from "./work-projects-model"

/** Which chats wait for the owner (a question, a plan, a result) and in which an agent works. */
export function useChatAttention(chatIds: readonly string[]): ChatAttention {
  const loadingSubChats = useAtomValue(loadingSubChatsAtom)
  const pendingQuestions = useAtomValue(pendingUserQuestionsAtom)
  const resultStates = trpc.results.chatStates.useQuery(undefined, CHAT_STATES_QUERY_OPTIONS)
  // Plans are read only for the sub-chats that are open (as the sidebar does): the key changes with the open tabs
  const [version, setVersion] = useState(0)
  useEffect(() => {
    const onChange = () => setVersion((value) => value + 1)
    window.addEventListener(OPEN_SUB_CHATS_CHANGE_EVENT, onChange)
    return () => window.removeEventListener(OPEN_SUB_CHATS_CHANGE_EVENT, onChange)
  }, [])
  const openKey = useMemo(() => { void version; return chatIds.flatMap((id) => readOpenSubChatIds(id)).sort().join("|") }, [chatIds, version])
  const openSubChatIds = useMemo(() => (openKey ? openKey.split("|") : []), [openKey])
  const plans = trpc.chats.getPendingPlanApprovals.useQuery({ openSubChatIds }, { enabled: openSubChatIds.length > 0, placeholderData: (previous) => previous })

  return useMemo(() => {
    const loading = new Set<string>([...loadingSubChats.values()])
    const questions = new Set<string>([...pendingQuestions.values()].map((question) => question.parentChatId))
    const planned = new Set<string>((plans.data ?? []).map((plan) => plan.chatId))
    const results = resultStates.data
    return { loading, waiting: (id: string) => questions.has(id) || planned.has(id) || results?.[id] === "waiting" }
  }, [loadingSubChats, pendingQuestions, plans.data, resultStates.data])
}

export interface WorkProjectsData {
  isLoading: boolean
  error: boolean
  refetch: () => void
  projects: WpProject[]
  /** Chats of the project as `chats.list` gives them (names, branches), by project id. */
  chatsByProject: Map<string, SidebarChat[]>
}

export function useWorkProjectsData(): WorkProjectsData {
  const t = useT()
  const overview = trpc.projectOrchestrator.overview.useQuery(undefined, { staleTime: 5_000 })
  const list = trpc.chats.list.useQuery({})
  const chatsByProject = useMemo(() => {
    const map = new Map<string, SidebarChat[]>()
    for (const chat of list.data ?? []) {
      if (!chat.projectId) continue
      const row: SidebarChat = { id: chat.id, name: chat.name, branch: chat.branch, updatedAt: chat.updatedAt, createdAt: chat.createdAt, projectId: chat.projectId }
      const rows = map.get(chat.projectId)
      if (rows) rows.push(row); else map.set(chat.projectId, [row])
    }
    return map
  }, [list.data])
  const chatIds = useMemo(() => [...chatsByProject.values()].flat().map((chat) => chat.id), [chatsByProject])
  const attention = useChatAttention(chatIds)
  const mainChatName = t("macDock.projects.mainChat")
  const projects = useMemo(
    () => buildWorkProjects(overview.data ?? [], chatsByProject, attention, mainChatName),
    [overview.data, chatsByProject, attention, mainChatName],
  )
  return { isLoading: overview.isLoading, error: Boolean(overview.error), refetch: () => void overview.refetch(), projects, chatsByProject }
}
