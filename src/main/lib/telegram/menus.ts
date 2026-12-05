/**
 * The bot's inline keyboards, as pure views: a list page, a project card, a task list, an agent picker, a stop
 * confirmation. Each view is `{ text, keyboard }`; bot.ts sends it or edits a message to it. No Telegram calls and no
 * Gora calls here. Buttons carry callback data of at most 64 bytes (Telegram's limit): data that does not fit is
 * swapped for a short token (`CallbackTokens`), and a token that expired answers "the button is out of date".
 * There is no Mini App: no `web_app` button anywhere.
 */
import { randomBytes } from "node:crypto"
import type { InlineKeyboardButton } from "./api"
import type { PortAgent, PortProjectOverview, PortTask } from "./port"
import type { BotText } from "./texts"

export const CALLBACK_DATA_MAX_BYTES = 64
export const PAGE_SIZE = { projects: 6, tasks: 5, agents: 6 } as const

const TERMINAL_TASK_STATUSES = new Set(["done", "completed", "failed", "cancelled"])
/** A task that still runs or waits (queued, running, needs input, stalled). */
export const isActiveTask = (status: string): boolean => !TERMINAL_TASK_STATUSES.has(status)

export interface View { text: string; keyboard?: InlineKeyboardButton[][] }
export interface TaskRow { task: PortTask; project: { id: string; name: string } }

/** Short stand-ins for callback data that is too long; they live in memory for an hour. */
export class CallbackTokens {
  private readonly map = new Map<string, { data: string; expires: number }>()
  constructor(private readonly now: () => number = Date.now, private readonly ttlMs = 60 * 60_000) {}

  /** The data itself when it fits the limit, else a token for it. */
  shorten(data: string): string {
    if (Buffer.byteLength(data) <= CALLBACK_DATA_MAX_BYTES) return data
    const token = `~${randomBytes(6).toString("base64url")}`
    this.map.set(token, { data, expires: this.now() + this.ttlMs })
    if (this.map.size > 500) for (const [key, entry] of this.map) if (entry.expires < this.now()) this.map.delete(key)
    return token
  }

  /** The data behind a button press, or null for an unknown or expired token. */
  resolve(data: string): string | null {
    if (!data.startsWith("~")) return data
    const entry = this.map.get(data)
    return entry && entry.expires > this.now() ? entry.data : null
  }
}

export function pageOf<T>(items: T[], page: number, size: number): { items: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(items.length / size))
  const current = Math.min(Math.max(Number.isFinite(page) ? Math.trunc(page) : 0, 0), pages - 1)
  return { items: items.slice(current * size, (current + 1) * size), page: current, pages }
}

const clip = (text: string, length = 56): string => (text.length > length ? `${text.slice(0, length - 1)}…` : text)

export const taskStatusLabel = (t: BotText, status: string): string => {
  const known = ["queued", "running", "needs_input", "stalled", "done", "completed", "failed", "cancelled"]
  return known.includes(status) ? t(`taskStatus.${status}`) : status
}

/** "◀ 2/5 ▶" under a list; `data(page)` is the callback data that opens a page. */
function pagerRow(t: BotText, cb: (data: string) => string, page: number, pages: number, data: (page: number) => string): InlineKeyboardButton[] | null {
  if (pages <= 1) return null
  const row: InlineKeyboardButton[] = []
  if (page > 0) row.push({ text: t("icon.prev"), callback_data: cb(data(page - 1)) })
  row.push({ text: `${page + 1}/${pages}`, callback_data: cb(data(page)) })
  if (page < pages - 1) row.push({ text: t("icon.next"), callback_data: cb(data(page + 1)) })
  return row
}

const pageNote = (t: BotText, page: number, pages: number): string => (pages > 1 ? ` · ${t("page.of", { page: page + 1, pages })}` : "")

export const activeCount = (project: { tasks: PortTask[] }): number => project.tasks.filter((task) => isActiveTask(task.status)).length

export function projectListView(t: BotText, cb: (data: string) => string, projects: PortProjectOverview[], page: number): View {
  const view = pageOf(projects, page, PAGE_SIZE.projects)
  const keyboard: InlineKeyboardButton[][] = view.items.map((project) => {
    const count = activeCount(project)
    return [{ text: clip(`${t("kindIcon.project")} ${project.name}${count ? ` · ${count}` : ""}`), callback_data: cb(`pc:${project.id}:${view.page}`) }]
  })
  const pager = pagerRow(t, cb, view.page, view.pages, (target) => `pp:${target}`)
  if (pager) keyboard.push(pager)
  return { text: `${t("projects.title")}${pageNote(t, view.page, view.pages)}`, keyboard }
}

export interface CardRights { bind: boolean; task: boolean }

export function projectCardView(t: BotText, cb: (data: string) => string, project: PortProjectOverview, rights: CardRights, backPage: number): View {
  const lines = [`${t("kindIcon.project")} ${project.name}`]
  if (project.visibility === "private") lines.push(t("projectCard.private"))
  lines.push(t("projectCard.tasks", { count: activeCount(project) }))
  const first: InlineKeyboardButton[] = []
  if (rights.bind) first.push({ text: `${t("icon.bind")} ${t("projectCard.bind")}`, callback_data: cb(`pb:${project.id}`) })
  first.push({ text: `${t("icon.tasks")} ${t("projectCard.tasksButton")}`, callback_data: cb(`pt:${project.id}:0`) })
  const second: InlineKeyboardButton[] = []
  if (rights.task) second.push({ text: `${t("icon.newTask")} ${t("projectCard.newTask")}`, callback_data: cb(`pn:${project.id}`) })
  second.push({ text: `${t("icon.status")} ${t("projectCard.status")}`, callback_data: cb(`ps:${project.id}`) })
  return { text: lines.join("\n"), keyboard: [first, second, [{ text: `${t("icon.back")} ${t("projectCard.back")}`, callback_data: cb(`pp:${backPage}`) }]] }
}

export interface TaskListOptions {
  /** "tp" (the chat's scope) or "pt:<projectId>" (one project): where the pager points. */
  scope: string
  title: string
  showProject: boolean
  canStop: boolean
  /** Callback data of a «back» row (a project's list goes back to its card). */
  back?: { label: string; data: string }
}

export function taskListView(t: BotText, cb: (data: string) => string, rows: TaskRow[], page: number, options: TaskListOptions): View {
  const view = pageOf(rows, page, PAGE_SIZE.tasks)
  const offset = view.page * PAGE_SIZE.tasks
  const lines = view.items.map(({ task, project }, index) => `${offset + index + 1}. ${options.showProject ? `${project.name}: ` : ""}${task.title} — ${taskStatusLabel(t, task.status)}`)
  const keyboard: InlineKeyboardButton[][] = view.items.map(({ task }, index) => {
    const n = offset + index + 1
    const row: InlineKeyboardButton[] = [{ text: `${t("icon.status")} ${n} · ${t("tasksView.status")}`, callback_data: cb(`ts:${task.id}`) }]
    if (options.canStop) row.push({ text: `${t("icon.stop")} ${n} · ${t("tasksView.stop")}`, callback_data: cb(`tx:${task.id}`) })
    return row
  })
  const pager = pagerRow(t, cb, view.page, view.pages, (target) => (options.scope === "tp" ? `tp:${target}` : `${options.scope}:${target}`))
  if (pager) keyboard.push(pager)
  if (options.back) keyboard.push([{ text: `${t("icon.back")} ${options.back.label}`, callback_data: cb(options.back.data) }])
  return { text: `${options.title}${pageNote(t, view.page, view.pages)}\n${lines.join("\n")}`, keyboard }
}

export function agentListView(t: BotText, cb: (data: string) => string, agents: PortAgent[], page: number): View {
  const view = pageOf(agents, page, PAGE_SIZE.agents)
  const keyboard: InlineKeyboardButton[][] = view.items.map((agent) => [{ text: clip(`${t("kindIcon.agent")} ${agent.name}`), callback_data: cb(`ag:${agent.slug}`) }])
  const pager = pagerRow(t, cb, view.page, view.pages, (target) => `ap:${target}`)
  if (pager) keyboard.push(pager)
  return { text: `${t("agentPick.title")}${pageNote(t, view.page, view.pages)}`, keyboard }
}

export function stopConfirmView(t: BotText, cb: (data: string) => string, task: PortTask): View {
  return {
    text: t("stopTask.confirm", { title: task.title }),
    keyboard: [[
      { text: `${t("icon.yes")} ${t("stopTask.yes")}`, callback_data: cb(`ty:${task.id}`) },
      { text: `${t("icon.no")} ${t("stopTask.no")}`, callback_data: cb(`tn:${task.id}`) },
    ]],
  }
}

/** What a task is, in one line: status, model, project (the toast of «Статус», the description of an inline result). */
export function taskDetails(t: BotText, row: TaskRow): string {
  return [taskStatusLabel(t, row.task.status), row.task.model ?? row.task.provider, row.project.name].filter(Boolean).join(" · ")
}

/** Collect the tasks of the projects a person may see (a private project is the owner's). */
export function taskRowsOf(projects: PortProjectOverview[], options: { active?: boolean } = {}): TaskRow[] {
  return projects.flatMap((project) => project.tasks
    .filter((task) => options.active === undefined || isActiveTask(task.status) === options.active)
    .map((task) => ({ task, project: { id: project.id, name: project.name } })))
}

/** The projects a person may see: private ones only for the owner. */
export const visibleTo = (role: string, projects: PortProjectOverview[]): PortProjectOverview[] => projects.filter((project) => project.visibility !== "private" || role === "owner")
