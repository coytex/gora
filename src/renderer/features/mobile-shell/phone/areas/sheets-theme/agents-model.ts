import type { WpProject } from "../../../../work-projects/work-projects-model"

/** A row of the «Агенты в работе» sheet. */
export interface AgentsSheetRow {
  projectId: string
  projectName: string
  chatId: string
  chatName: string | null
  state: "wait" | "work" | "done"
  /** The project's main chat: the only one a stop-all (`projectOrchestrator.cancelAll`) is defined for. */
  isMain: boolean
  /** Last activity (a chat's `updatedAt`); null when the model has none (the main chat). */
  at: Date | null
}

export interface AgentsSheetModel {
  /** Waiting first, then running. */
  active: AgentsSheetRow[]
  /** Idle chats that were active recently (newest first). */
  finished: AgentsSheetRow[]
  waiting: number
  running: number
}

export const FINISHED_WINDOW_MS = 12 * 3_600_000
export const FINISHED_LIMIT = 5

/** Pure: the sheet's rows from the «Рабочие проекты» model. `now` is injected for tests. */
export function buildAgentsSheetModel(projects: readonly WpProject[], now: number): AgentsSheetModel {
  const active: AgentsSheetRow[] = []
  const finished: AgentsSheetRow[] = []
  for (const wp of projects) {
    for (const chat of wp.chats) {
      const row: AgentsSheetRow = { projectId: wp.project.id, projectName: wp.project.name, chatId: chat.id, chatName: chat.isMain ? null : chat.name, state: chat.state === "idle" ? "done" : chat.state, isMain: chat.isMain, at: chat.updatedAt }
      if (chat.state !== "idle") active.push(row)
      else if (!chat.isMain && chat.updatedAt && now - chat.updatedAt.getTime() <= FINISHED_WINDOW_MS && now >= chat.updatedAt.getTime()) finished.push(row)
    }
  }
  active.sort((a, b) => (a.state === b.state ? 0 : a.state === "wait" ? -1 : 1))
  finished.sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0))
  return { active, finished: finished.slice(0, FINISHED_LIMIT), waiting: active.filter((r) => r.state === "wait").length, running: active.filter((r) => r.state === "work").length }
}

/** «14 мин» / «3 ч» / «2 д» from a duration in ms; null input gives null. */
export function ageParts(at: Date | null, now: number): { unit: "min" | "hour" | "day"; n: number } | null {
  if (!at) return null
  const minutes = Math.max(1, Math.round((now - at.getTime()) / 60_000))
  if (minutes < 60) return { unit: "min", n: minutes }
  if (minutes < 60 * 24) return { unit: "hour", n: Math.round(minutes / 60) }
  return { unit: "day", n: Math.round(minutes / 1440) }
}
