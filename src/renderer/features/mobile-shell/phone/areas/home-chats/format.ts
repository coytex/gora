/**
 * Pure helpers of the phone «Главная» and «Чаты»: the stamp on a chat row, the project tile letters, the status line of a
 * project, the day list of «На сегодня». No React, no tRPC: unit-tested in format.test.ts.
 */
import type { Translate } from "../../../../../../shared/i18n"
import type { WpChat, WpProject } from "../../../../work-projects/work-projects-model"
import { listedChats } from "../../../../work-projects/work-projects-model"
import { isActiveTaskStatus } from "../../../../project-orchestrator/task-status"

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()

/** «09:12» today, «вчера», «2 дек» this year, «2 дек 2025» before. Empty when there is no date. */
export function chatStamp(date: Date | null | undefined, t: Translate, locale: string, now: Date = new Date()): string {
  if (!date || Number.isNaN(date.getTime())) return ""
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000)
  if (days <= 0) return date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
  if (days === 1) return t("phoneHome.yesterday")
  const sameYear = date.getFullYear() === now.getFullYear()
  return date.toLocaleDateString(locale, sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" }).replace(/\.$/, "")
}

/** «Сб, 5 декабря»: the title of Главная. */
export function dayTitle(date: Date, locale: string): string {
  const raw = date.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "long" }).replace(/^(\p{L})/u, (letter) => letter.toUpperCase())
  return raw.replace(/\./, "")
}

/** Tile letters of a project: «Gora Mobile» -> «GM», «Лендинг» -> «Л», «Личный бюджет» -> «ЛБ». */
export function projectInitials(name: string): string {
  const words = name.trim().split(/[\s\-_.]+/).filter(Boolean)
  if (words.length === 0) return "?"
  const letters = words.length === 1 ? [...words[0]!].slice(0, 1) : words.slice(0, 2).map((word) => [...word][0] ?? "")
  return letters.join("").toUpperCase()
}

export interface ProjectStatus {
  working: number
  waiting: number
  /** The chats the owner can open (the main chat not counted). */
  chats: number
  /** Tasks in flight (queued, running, needs input, stalled). */
  tasks: number
}

export function projectStatus(wp: WpProject): ProjectStatus {
  return {
    working: wp.chats.filter((chat) => chat.state === "work").length,
    waiting: wp.chats.filter((chat) => chat.state === "wait").length,
    chats: listedChats(wp.chats).length,
    tasks: wp.project.tasks.filter((task) => isActiveTaskStatus(task.status)).length,
  }
}

/** The second line of a project row: what runs and what waits, else how big the project is. */
export function projectLine(status: ProjectStatus, t: Translate): { text: string; working: boolean } {
  if (status.working > 0 || status.waiting > 0) {
    const parts: string[] = []
    if (status.working > 0) parts.push(t("phoneHome.chats.working", { count: status.working }))
    if (status.waiting > 0) parts.push(t("phoneHome.chats.waiting", { count: status.waiting }))
    return { text: parts.join(" · "), working: status.working > 0 }
  }
  const chats = t("phoneHome.chats.chatCount", { count: status.chats })
  const tasks = status.tasks > 0 ? t("phoneHome.chats.taskCount", { count: status.tasks }) : t("phoneHome.chats.noTasks")
  return { text: `${chats} · ${tasks}`, working: false }
}

/** The recent chats of all projects (not the main chats), the freshest first, at most `limit`. */
export function recentChats(projects: readonly WpProject[], limit = 20): { chat: WpChat; project: WpProject }[] {
  const rows = projects.flatMap((project) => listedChats(project.chats).map((chat) => ({ chat, project })))
  const stamp = (row: { chat: WpChat }) => row.chat.updatedAt?.getTime() ?? 0
  return rows.sort((a, b) => stamp(b) - stamp(a)).slice(0, limit)
}

/** A narrow filter for the Чаты list: a project matches by its name, a chat by its name or its project's. */
export function matchesQuery(text: string, query: string): boolean {
  const q = query.trim().toLowerCase()
  return !q || text.toLowerCase().includes(q)
}

export interface DayItem {
  key: string
  kind: "event" | "task" | "habit" | "reminder"
  /** 'HH:MM' for events, empty otherwise. */
  time: string
  title: string
  /** Muted second line: «30 минут · Meet», «до 18:00». */
  sub: string
  /** The sub line is a deadline that is close or past: drawn in the warm colour. */
  urgent: boolean
  done: boolean
  /** A streak for a habit. */
  streak: number | null
  /** For rows that can be ticked: its id in the source. */
  sourceId: string | null
  at: number
}

/** Timed items first by time, then the untimed ones in the order they came in. */
export function sortDay(items: readonly DayItem[]): DayItem[] {
  const timed = items.filter((item) => item.at > 0).sort((a, b) => a.at - b.at)
  const rest = items.filter((item) => item.at <= 0)
  return [...timed, ...rest]
}
