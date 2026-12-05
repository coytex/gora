import type { inferRouterOutputs } from "@trpc/server"
import type { RendererRouter } from "../../lib/trpc"
import type { SidebarChat } from "./project-chat-row"
import { translate } from "../../lib/i18n"
import { isActiveTaskStatus } from "./task-status"
import { splitByVisibility } from "./project-visibility"

export type OverviewProject = inferRouterOutputs<RendererRouter>["projectOrchestrator"]["overview"][number]
export type OverviewTask = OverviewProject["tasks"][number]

export interface ProjectRowModel {
  project: OverviewProject
  /** Chats of the project, newest first; its task chats (those live in «Фоновые задачи») only as search hits. */
  chats: SidebarChat[]
  /** The project itself matches (or there is no query): its Main chat row is shown. */
  showMainChat: boolean
}

/**
 * Newest created first. Ordering by last activity moved a row every time an agent wrote something, so the list shifted
 * under the pointer and a click landed on another chat. Chats without a creation time fall back to their last activity.
 */
export function compareSidebarChats(a: SidebarChat, b: SidebarChat): number {
  const at = (a.createdAt ?? a.updatedAt)?.getTime() ?? 0
  const bt = (b.createdAt ?? b.updatedAt)?.getTime() ?? 0
  return bt - at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

/** Single source of truth for what the sidebar shows under each project (rendering and keyboard order). */
export function buildProjectRows(
  overview: OverviewProject[],
  chatsByProject: Map<string, SidebarChat[]>,
  query: string,
): ProjectRowModel[] {
  const rows: ProjectRowModel[] = []
  for (const project of overview) {
    const nameMatch = !query || project.name.toLowerCase().includes(query)
    // A task chat is told by its project_tasks row: parent_chat_id would hide every chat of the project (all have the main chat as parent).
    const taskChatIds = new Set(project.tasks.map(task => task.taskChatId))
    const projectChats = chatsByProject.get(project.id) ?? []
    const chats = projectChats
      .filter(chat => !taskChatIds.has(chat.id) && chat.id !== project.projectChatId && (nameMatch || (chat.name ?? "").toLowerCase().includes(query)))
    // Searching still finds a task chat by its task title or chat name.
    if (query) {
      for (const task of project.tasks) {
        const chat = projectChats.find(c => c.id === task.taskChatId)
        if (!task.title.toLowerCase().includes(query) && !(chat?.name ?? "").toLowerCase().includes(query)) continue
        chats.push(chat ?? { id: task.taskChatId, name: task.title, branch: null, updatedAt: null, projectId: project.id })
      }
    }
    chats.sort(compareSidebarChats)
    if (!nameMatch && chats.length === 0) continue
    rows.push({ project, chats, showMainChat: nameMatch })
  }
  return rows
}

/** Normal projects and private ones apart: the private ones get their own section below the list. */
export function splitProjectRows(rows: ProjectRowModel[]): { normal: ProjectRowModel[]; private: ProjectRowModel[] } {
  return splitByVisibility(rows, row => row.project.visibility)
}

/** Chat ids in display order: main chat, then the other chats — project by project. */
export function orderedChatIds(rows: ProjectRowModel[]): string[] {
  return rows.flatMap(row => [
    ...(row.showMainChat && row.project.projectChatId ? [row.project.projectChatId] : []),
    ...row.chats.map(c => c.id),
  ])
}

/**
 * Sidebar counters for one project: the number badge counts active tasks only
 * (failed/dismissed never), and the Main chat dot lights for tasks waiting on
 * the owner or running — never for failed ones. `reasons` feed the tooltip.
 */
export function projectTaskSignals(tasks: readonly OverviewTask[]): {
  activeCount: number
  needsInput: boolean
  running: boolean
  failed: number
  reasons: string[]
} {
  const reasons: string[] = []
  for (const task of tasks) {
    if (task.dismissed || !task.attention) continue
    reasons.push(`${task.title}: ${task.attention.reason}`)
  }
  return {
    activeCount: tasks.filter(task => isActiveTaskStatus(task.status)).length,
    needsInput: tasks.some(task => task.status === "needs_input" && task.waitingFor !== "main" && !task.waiting?.durable),
    running: tasks.some(task => task.status === "running"),
    failed: tasks.filter(task => task.status === "failed" && !task.dismissed).length,
    reasons,
  }
}

/**
 * What the dot on a project's «Главный чат» and the project heading say. The main chat's dot is about the main chat and
 * the task chats that live behind it (they have no row of their own). Other chats of the project are rows with their
 * own indicators: their work must not light the main chat, which read as «something new there» when nothing was.
 * `any*` is the whole project, for the heading while the project is folded and the rows are not visible.
 */
export function mainChatSignals(
  project: Pick<OverviewProject, "projectChatId" | "tasks">,
  otherChatIds: readonly string[],
  state: { loading: ReadonlySet<string>; waiting: (chatId: string) => boolean },
): { needsYou: boolean; running: boolean; waitingCount: number; anyNeedsYou: boolean; anyRunning: boolean } {
  const task = projectTaskSignals(project.tasks)
  const taskChatIds = project.tasks.map(t => t.taskChatId)
  const own = [...(project.projectChatId ? [project.projectChatId] : []), ...taskChatIds]
  const waitingOwn = own.filter(state.waiting)
  const waitingOthers = otherChatIds.filter(state.waiting)
  const needsYou = task.needsInput || waitingOwn.length > 0
  const running = task.running || own.some(id => state.loading.has(id))
  return {
    needsYou,
    running,
    waitingCount: waitingOwn.length,
    anyNeedsYou: needsYou || waitingOthers.length > 0,
    anyRunning: running || otherChatIds.some(id => state.loading.has(id)),
  }
}

export interface StripCounts { running: number; needsInput: number; waiting: number; failed: number; finished: number }

/** Counts for the task summary in the chat header. Failed and dismissed tasks are never active. */
export function taskStripCounts(list: ReadonlyArray<{ status: string; dismissed?: boolean; waitingFor?: "main" | "owner" | null; waiting?: { durable?: boolean; reason?: string; until?: number } | null }>): StripCounts {
  const active = list.filter((t) => isActiveTaskStatus(t.status))
  const running = active.filter((t) => t.status === "running").length
  // Only a question that is the owner's counts as «ждёт ответа»; one the main agent answers is waiting like a queued task.
  const needsInput = active.filter((t) => t.status === "needs_input" && t.waitingFor !== "main" && !t.waiting?.durable).length
  const failed = list.filter((t) => t.status === "failed" && !t.dismissed).length
  return {
    running,
    needsInput,
    waiting: active.length - running - needsInput,
    failed,
    finished: list.length - active.length - failed,
  }
}

/** «2 выполняются · 1 ждёт ответа · 3 в очереди · 1 с ошибкой · 21 завершено»: the number first, only the non-zero parts. */
export function taskStripSummary(counts: StripCounts): string {
  return [
    counts.running > 0 && translate("macDock.taskStrip.running", { count: counts.running }),
    counts.needsInput > 0 && translate("macDock.taskStrip.needsInput", { count: counts.needsInput }),
    counts.waiting > 0 && translate("macDock.taskStrip.waiting", { count: counts.waiting }),
    counts.failed > 0 && translate("macDock.taskStrip.failed", { count: counts.failed }),
    counts.finished > 0 && translate("macDock.taskStrip.finished", { count: counts.finished }),
  ].filter(Boolean).join(" · ")
}
