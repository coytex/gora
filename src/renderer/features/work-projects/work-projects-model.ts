/**
 * «Рабочие проекты» and the header's chat switcher share one model: a project with its chats, each with a state
 * (waits for the owner, an agent works, idle) and a last activity. Pure functions only: the hook that feeds them
 * from the queries is in use-work-projects-data.ts.
 */
import type { Translate } from "../../../shared/i18n"
import { buildProjectRows, mainChatSignals, type OverviewProject } from "../project-orchestrator/project-rows"
import type { SidebarChat } from "../project-orchestrator/project-chat-row"

export type ChatState = "wait" | "work" | "idle"
export type ProjectFilter = "all" | "wait" | "work"

export interface WpChat {
  id: string
  name: string | null
  branch: string | null
  updatedAt: Date | null
  state: ChatState
  /** The project's main chat («Главный чат»): it cannot be renamed, archived or deleted. */
  isMain: boolean
}

export interface WpProject {
  project: OverviewProject
  /** The main chat first (when the project has one), then the other chats, newest created first. */
  chats: WpChat[]
  state: ChatState
  lastActivity: Date | null
}

/** What is going on with chats right now: which run, which wait for the owner. */
export interface ChatAttention {
  loading: ReadonlySet<string>
  waiting: (chatId: string) => boolean
}

const STATE_RANK: Record<ChatState, number> = { wait: 0, work: 1, idle: 2 }

const time = (date: Date | null | undefined) => date?.getTime() ?? 0

/** The projects with their chats and states. Task chats live behind the main chat and are not listed. */
export function buildWorkProjects(
  overview: readonly OverviewProject[],
  chatsByProject: Map<string, SidebarChat[]>,
  attention: ChatAttention,
  mainChatName: string,
): WpProject[] {
  return buildProjectRows([...overview], chatsByProject, "").map(({ project, chats }) => {
    const signals = mainChatSignals(project, chats.map((chat) => chat.id), attention)
    const others: WpChat[] = chats.map((chat) => ({
      id: chat.id,
      name: chat.name,
      branch: chat.branch,
      updatedAt: chat.updatedAt,
      state: attention.waiting(chat.id) ? "wait" : attention.loading.has(chat.id) ? "work" : "idle",
      isMain: false,
    }))
    const main: WpChat[] = project.projectChatId
      ? [{ id: project.projectChatId, name: mainChatName, branch: null, updatedAt: null, state: signals.needsYou ? "wait" : signals.running ? "work" : "idle", isMain: true }]
      : []
    const lastActivity = [project.updatedAt ? new Date(project.updatedAt) : null, ...chats.map((chat) => chat.updatedAt)]
      .reduce<Date | null>((best, date) => (date && time(date) > time(best) ? date : best), null)
    return {
      project,
      chats: [...main, ...others],
      state: signals.anyNeedsYou ? "wait" : signals.anyRunning ? "work" : "idle",
      lastActivity,
    }
  })
}

/** Waiting first, then working, then by last activity (newest first), then by name. */
export function compareWorkProjects(a: WpProject, b: WpProject): number {
  return STATE_RANK[a.state] - STATE_RANK[b.state]
    || time(b.lastActivity) - time(a.lastActivity)
    || a.project.name.localeCompare(b.project.name)
}

/** A project matches a search by its name, by any chat name or by a task title. */
export function projectMatches(wp: WpProject, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return wp.project.name.toLowerCase().includes(q)
    || wp.chats.some((chat) => !chat.isMain && (chat.name ?? "").toLowerCase().includes(q))
    || wp.project.tasks.some((task) => task.title.toLowerCase().includes(q))
}

/** Pinned projects first, in pin order; the others keep the order they came in. */
export function pinnedProjectsFirst<T extends { project: { id: string } }>(list: readonly T[], pinnedIds: readonly string[]): T[] {
  if (pinnedIds.length === 0) return [...list]
  const rank = new Map(pinnedIds.map((id, index) => [id, index]))
  const pinned = list.filter((wp) => rank.has(wp.project.id)).sort((a, b) => rank.get(a.project.id)! - rank.get(b.project.id)!)
  return [...pinned, ...list.filter((wp) => !rank.has(wp.project.id))]
}

export function filterProjects(list: readonly WpProject[], filter: ProjectFilter, query: string, pinnedIds: readonly string[] = []): WpProject[] {
  return pinnedProjectsFirst(list.filter((wp) => (filter === "all" || wp.state === filter) && projectMatches(wp, query)).sort(compareWorkProjects), pinnedIds)
}

export function filterCounts(list: readonly WpProject[]): Record<ProjectFilter, number> {
  return { all: list.length, wait: list.filter((wp) => wp.state === "wait").length, work: list.filter((wp) => wp.state === "work").length }
}

/** The chats a list shows: the main chat is not one of them, it opens by itself when the project is picked. */
export const listedChats = (chats: readonly WpChat[]): WpChat[] => chats.filter((chat) => !chat.isMain)

/** Chats of one project in the three groups of the page (the main chat is not listed): pinned first inside a group. */
export function groupChats(chats: readonly WpChat[], pinned: ReadonlySet<string> = new Set()): Record<ChatState, WpChat[]> {
  const rank = (chat: WpChat) => (pinned.has(chat.id) ? 0 : 1)
  const sorted = listedChats(chats).sort((a, b) => rank(a) - rank(b))
  return {
    wait: sorted.filter((chat) => chat.state === "wait"),
    work: sorted.filter((chat) => chat.state === "work"),
    idle: sorted.filter((chat) => chat.state === "idle"),
  }
}

/** Chats for the header switcher (not the main chat): waiting first, then the others in their order; narrowed by a search. */
export function switcherChats(chats: readonly WpChat[], query: string, untitled: string): WpChat[] {
  const q = query.trim().toLowerCase()
  return listedChats(chats)
    .sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state])
    .filter((chat) => !q || (chat.name ?? untitled).toLowerCase().includes(q))
}

/** «сейчас», «12 мин», «3 дн»: the same short units as the old sidebar. */
export function formatAgo(date: Date | null | undefined, t: Translate, now = Date.now()): string {
  if (!date) return ""
  const diff = now - date.getTime()
  const minutes = Math.floor(diff / 60_000)
  const hours = Math.floor(diff / 3_600_000)
  const days = Math.floor(diff / 86_400_000)
  if (minutes < 1) return t("shell.sidebar.ago.now")
  if (minutes < 60) return t("shell.sidebar.ago.minutes", { n: minutes })
  if (hours < 24) return t("shell.sidebar.ago.hours", { n: hours })
  if (days < 7) return t("shell.sidebar.ago.days", { n: days })
  if (days < 30) return t("shell.sidebar.ago.weeks", { n: Math.floor(days / 7) })
  if (days < 365) return t("shell.sidebar.ago.months", { n: Math.floor(days / 30) })
  return t("shell.sidebar.ago.years", { n: Math.floor(days / 365) })
}

// ---- the projects browser (picker of the new-chat form): sections, search, order ----

export type ProjectSort = "activity" | "name"
export type BrowserFilter = ProjectFilter | "archive"

/** A project counts as «Недавние» for this long after its last activity (or while its state is not idle). */
export const RECENT_WINDOW_MS = 48 * 3_600_000

export interface BrowserSections {
  pinned: WpProject[]
  recent: WpProject[]
  rest: WpProject[]
  /** Private projects (not archived): a collapsed fold of their own. */
  private: WpProject[]
  /** Archived projects (normal and private): only behind the «Архив» chip. */
  archived: WpProject[]
}

const byName = (a: WpProject, b: WpProject) => a.project.name.localeCompare(b.project.name)
const byActivity = (a: WpProject, b: WpProject) => time(b.lastActivity) - time(a.lastActivity) || byName(a, b)

/**
 * The browser's sections: pinned (in pin order), recent (unpinned, active in the last 48 h or not idle, waiting first),
 * the rest (by activity, or by name), private apart, archived apart. The state filter narrows every section.
 */
export function browserSections(
  list: readonly WpProject[],
  opts: { filter?: ProjectFilter; pinnedIds?: readonly string[]; archivedIds?: ReadonlySet<string>; sort?: ProjectSort; now?: number },
): BrowserSections {
  const { filter = "all", pinnedIds = [], archivedIds = new Set<string>(), sort = "activity", now = Date.now() } = opts
  const pinnedRank = new Map(pinnedIds.map((id, index) => [id, index]))
  const sections: BrowserSections = { pinned: [], recent: [], rest: [], private: [], archived: [] }
  for (const wp of list) {
    if (filter !== "all" && wp.state !== filter) continue
    if (archivedIds.has(wp.project.id)) sections.archived.push(wp)
    else if (wp.project.visibility === "private") sections.private.push(wp)
    else if (pinnedRank.has(wp.project.id)) sections.pinned.push(wp)
    else if (wp.state !== "idle" || (wp.lastActivity && now - time(wp.lastActivity) <= RECENT_WINDOW_MS)) sections.recent.push(wp)
    else sections.rest.push(wp)
  }
  sections.pinned.sort((a, b) => pinnedRank.get(a.project.id)! - pinnedRank.get(b.project.id)!)
  const order = sort === "name" ? byName : byActivity
  sections.recent.sort(sort === "name" ? byName : compareWorkProjects)
  sections.rest.sort(order)
  sections.private.sort(sort === "name" ? byName : compareWorkProjects)
  sections.archived.sort(order)
  return sections
}

export interface ProjectHit {
  wp: WpProject
  /** The project's own name matched. */
  nameMatch: boolean
  /** The chat or task title that matched when the name did not (shown on the tile's second line). */
  hit: string | null
}

/** Search results: name matches first (by activity), then the projects found by a chat or task title. Archived and private ones included. */
export function searchProjects(list: readonly WpProject[], query: string): ProjectHit[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const hits: ProjectHit[] = []
  for (const wp of list) {
    if (!projectMatches(wp, q)) continue
    const nameMatch = wp.project.name.toLowerCase().includes(q)
    const chat = nameMatch ? null : wp.chats.find((item) => !item.isMain && (item.name ?? "").toLowerCase().includes(q))?.name
      ?? wp.project.tasks.find((task) => task.title.toLowerCase().includes(q))?.title ?? null
    hits.push({ wp, nameMatch, hit: chat })
  }
  return hits.sort((a, b) => Number(b.nameMatch) - Number(a.nameMatch) || byActivity(a.wp, b.wp))
}

/** Splits a text around the first case-insensitive occurrence of the query: [before, match, after]. */
export function splitAroundMatch(text: string, query: string): [string, string, string] {
  const q = query.trim().toLowerCase()
  const at = q ? text.toLowerCase().indexOf(q) : -1
  return at < 0 ? [text, "", ""] : [text.slice(0, at), text.slice(at, at + q.length), text.slice(at + q.length)]
}

/** Next index of a roving cursor in a grid of `columns` columns over `count` tiles; null when the key does not move it. */
export function gridCursorMove(key: string, index: number, count: number, columns: number): number | null {
  if (count === 0) return null
  const cols = Math.max(1, columns)
  switch (key) {
    case "ArrowRight": return index + 1 < count ? index + 1 : null
    case "ArrowLeft": return index > 0 ? index - 1 : null
    case "ArrowDown": return index + cols < count ? index + cols : (Math.floor(index / cols) < Math.floor((count - 1) / cols) ? count - 1 : null)
    case "ArrowUp": return index - cols >= 0 ? index - cols : null
    case "Home": return 0
    case "End": return count - 1
    default: return null
  }
}
