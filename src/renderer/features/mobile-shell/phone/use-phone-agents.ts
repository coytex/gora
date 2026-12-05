import { useMemo } from "react"
import { trpc } from "../../../lib/trpc"
import { useWorkProjectsData } from "../../work-projects/use-work-projects-data"

import { strayRunRows, type PhoneAgentRow } from "./stray-runs"

export type { PhoneAgentRow }

/**
 * The agents that are working or waiting for the owner right now: the data «Рабочие проекты» already reads, plus the server's
 * active runs (a chat of the phone shell is unmounted when the owner leaves it, so only the server knows that it still works;
 * this also counts the Gora chat, which is no project). `running` is the number on the «Агенты в работе · N» pill.
 */
export function usePhoneAgents(): { running: number; waiting: number; rows: PhoneAgentRow[] } {
  const { projects } = useWorkProjectsData()
  const overview = trpc.projectOrchestrator.overview.useQuery(undefined, { staleTime: 5_000 })
  const active = trpc.runs.listActive.useQuery(undefined, { refetchInterval: 4_000, staleTime: 2_000 })
  return useMemo(() => {
    const rows: PhoneAgentRow[] = []
    const shown = new Set<string>()
    const owner = new Map<string, { id: string; name: string }>()
    for (const wp of projects) {
      for (const chat of wp.chats) {
        owner.set(chat.id, { id: wp.project.id, name: wp.project.name })
        if (chat.state === "idle") continue
        shown.add(wp.project.id)
        rows.push({ projectId: wp.project.id, projectName: wp.project.name, chatId: chat.id, chatName: chat.name, state: chat.state })
      }
    }
    for (const project of overview.data ?? []) {
      const wp = projects.find((item) => item.project.id === project.id)
      if (wp) for (const task of project.tasks ?? []) if (task.taskChatId) owner.set(task.taskChatId, { id: wp.project.id, name: wp.project.name })
    }
    const runChatIds = (active.data ?? []).filter((run) => !run.parentRunId && run.chatId).map((run) => run.chatId)
    rows.push(...strayRunRows(runChatIds, shown, owner))
    rows.sort((a, b) => (a.state === b.state ? 0 : a.state === "wait" ? -1 : 1))
    return { running: rows.filter((r) => r.state === "work").length, waiting: rows.filter((r) => r.state === "wait").length, rows }
  }, [projects, overview.data, active.data])
}
