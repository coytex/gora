import { compareWorkProjects, listedChats, pinnedProjectsFirst, type WpProject } from "../work-projects/work-projects-model"
import { isPrivateProject } from "../project-orchestrator/project-visibility"
import type { OverviewProject } from "../project-orchestrator/project-rows"

/** How many chats the sidebar shows under the open project. */
export const SIDEBAR_CHAT_LIMIT = 5

export interface SidebarProjectRow {
  id: string
  name: string
  project: Pick<OverviewProject, "id" | "iconAssetId" | "iconPath" | "updatedAt">
  /** One of its chats waits for the owner. */
  waiting: boolean
  /** An agent works in it. */
  working: boolean
  /** Names of its chats (the main chat has none), for the search. */
  chatNames: string[]
  /** The owner pinned it: it is listed first, under «Закреплённые». */
  pinned?: boolean
  /** A private project (it sits in its own section on «Все проекты»): it cannot be archived from the sidebar. */
  private?: boolean
}
/** A chat under the open project. The main chat is not one: it opens with the project. */
export interface SidebarChatItem { id: string; name: string | null; waiting: boolean }
export interface SidebarModel {
  /** All work projects that are not archived: the pinned ones first (in pin order), then waiting for the owner, then working, then by last activity. */
  projects: SidebarProjectRow[]
  /** The archived projects (most recent first), for the quiet «Архив» row at the end of the list. */
  archivedProjects: SidebarProjectRow[]
  /** The project whose chat (or new-chat form) is open, if any. */
  openProjectId: string | null
  chats: SidebarChatItem[]
  /** Chats of the open project (not its main chat) that did not fit: «Ещё N». */
  moreCount: number
}

export interface SidebarModelInput {
  /** The work projects as «Рабочие проекты» reads them (same data, same waiting / working logic). */
  workProjects: readonly WpProject[]
  archivedProjectIds: ReadonlySet<string>
  selectedChatId: string | null
  /** The project of the new-chat form / draft when no chat is open. */
  fallbackProjectId: string | null
  /** Pinned project ids, in pin order. */
  pinnedProjectIds?: readonly string[]
}

/** The sidebars projects and the open projects chats, taken from the work projects model. */
export function buildSidebarModel(input: SidebarModelInput): SidebarModel {
  const { workProjects, archivedProjectIds, selectedChatId } = input
  // Private projects are listed too, as on the work projects page; archived ones are not
  const pinnedIds = input.pinnedProjectIds ?? []
  const pinned = new Set(pinnedIds)
  const usable = pinnedProjectsFirst(workProjects.filter((wp) => !archivedProjectIds.has(wp.project.id)).sort(compareWorkProjects), pinnedIds)
  const toRow = (wp: WpProject): SidebarProjectRow => ({
    id: wp.project.id,
    name: wp.project.name,
    project: wp.project,
    waiting: wp.state === "wait",
    working: wp.state === "work",
    chatNames: wp.chats.filter((chat) => !chat.isMain && chat.name).map((chat) => chat.name as string),
    pinned: pinned.has(wp.project.id),
    ...(isPrivateProject(wp.project) ? { private: true } : {}),
  })
  const projects = usable.map(toRow)
  const archivedProjects = workProjects.filter((wp) => archivedProjectIds.has(wp.project.id) && !isPrivateProject(wp.project)).sort(compareWorkProjects).map(toRow)

  // The open project: the one that owns the selected chat (its main chat and its task chats included)
  const owner = selectedChatId
    ? workProjects.find((wp) => wp.chats.some((chat) => chat.id === selectedChatId) || wp.project.tasks.some((task) => task.taskChatId === selectedChatId))?.project.id ?? null
    : null
  const openProjectId = owner ?? (selectedChatId ? null : input.fallbackProjectId)

  const open = usable.find((wp) => wp.project.id === openProjectId)
  // The main chat has no row of its own: its waiting state still marks the project row (SidebarProjectRow.waiting)
  const all: SidebarChatItem[] = listedChats(open?.chats ?? []).map((chat) => ({ id: chat.id, name: chat.name, waiting: chat.state === "wait" }))
  // Waiting ones first, the rest keep their order (newest first)
  const items = [...all.filter((item) => item.waiting), ...all.filter((item) => !item.waiting)]
  let shown = items.slice(0, SIDEBAR_CHAT_LIMIT)
  const active = items.find((item) => item.id === selectedChatId)
  // The chat that is open always has its row
  if (active && !shown.includes(active)) shown = [...shown.slice(0, SIDEBAR_CHAT_LIMIT - 1), active]
  return { projects, archivedProjects, openProjectId, chats: shown, moreCount: items.length - shown.length }
}

/** The sidebar search: a project matches by its name or by the name of any of its chats. */
export function filterSidebarProjects<T extends Pick<SidebarProjectRow, "name" | "chatNames">>(projects: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...projects]
  return projects.filter((row) => row.name.toLowerCase().includes(q) || row.chatNames.some((name) => name.toLowerCase().includes(q)))
}
