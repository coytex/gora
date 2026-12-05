import { useMemo } from "react"
import { useT } from "../../../../../lib/i18n"
import { useWorkProjectsData } from "../../../../work-projects/use-work-projects-data"
import type { WpChat, WpProject } from "../../../../work-projects/work-projects-model"

export interface ProjectScreenData {
  /** The project as «Рабочие проекты» reads it; null while it loads or when the id is unknown. */
  wp: WpProject | null
  name: string
  /** The chat the screen is on (the entry's chat, or null for the new-chat form). */
  chat: WpChat | null
  /** The chat the panels belong to: the entry's chat, else the project's main chat. */
  panelChatId: string | null
  working: number
  waiting: number
  /** Working + waiting chats other than the main chat: what «Задачи» lists. */
  tasks: number
}

/** Everything the project header and the segments need to know about the project, from the queries the sidebar already runs. */
export function useProjectScreen(projectId: string, chatId: string | null): ProjectScreenData {
  const { projects } = useWorkProjectsData()
  const t = useT()
  return useMemo(() => {
    const wp = projects.find((item) => item.project.id === projectId) ?? null
    const chat = chatId ? wp?.chats.find((item) => item.id === chatId) ?? null : null
    const chats = wp?.chats ?? []
    return {
      wp,
      name: wp?.project.name ?? t("phoneProject.loading"),
      chat,
      panelChatId: chatId ?? wp?.project.projectChatId ?? null,
      working: chats.filter((item) => item.state === "work").length,
      waiting: chats.filter((item) => item.state === "wait").length,
      tasks: chats.filter((item) => !item.isMain && item.state !== "idle").length,
    }
  }, [projects, projectId, chatId, t])
}
