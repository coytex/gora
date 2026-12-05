/**
 * Inline mode: a paired person types `@<bot> <text>` in any chat and gets a live list of projects, agents and tasks
 * (`answerInlineQuery`). Pure database reads through the port, never an agent call: the answer has to be fast.
 *
 *   (nothing) or free text   mixed top results: projects, agents, then active tasks (no more than 50, no paging)
 *   p / проект + text        projects          a / агент + text   agents
 *   t / задача + text        tasks, active first and then recent
 * Prefixed lists page with `next_offset` (50 a page). Who may see what is the commands' rule: an unpaired person gets
 * nothing but a «Connect» button, a viewer sees projects and tasks without the write helpers (and no agents), a
 * private project and its tasks are the owner's. A name the person may not see never reaches the answer.
 */
import { createHash } from "node:crypto"
import type { InlineArticle, InlineKeyboardButton, TelegramApi } from "./api"
import type { TelegramAuth } from "./auth"
import { RATE_LIMITS, type RateLimiter } from "./auth"
import { checkTelegramAction } from "../../../shared/telegram"
import type { GoraPort } from "./port"
import type { InboundInline } from "./router"
import { activeCount, isActiveTask, taskDetails, taskRowsOf, visibleTo, type TaskRow } from "./menus"
import type { Locale } from "../../../shared/i18n"
import { textsFor, type BotText } from "./texts"

export const INLINE_PAGE_SIZE = 50
/** Seconds Telegram may reuse an answer for the same person and query: short, the lists are live. */
export const INLINE_CACHE_SECONDS = 3
const MIXED_CAPS = { projects: 16, agents: 14, tasks: 20 } as const
const RECENT_TASKS_MAX = 30

export type InlineMode = "mixed" | "projects" | "agents" | "tasks"

const PREFIXES: Array<{ mode: InlineMode; pattern: RegExp }> = [
  // i18n-ignore: what a person types after @bot, in either language
  { mode: "projects", pattern: /^(?:p|проект|project)\s+/i },
  // i18n-ignore: what a person types after @bot, in either language
  { mode: "agents", pattern: /^(?:a|агент|agent)\s+/i },
  // i18n-ignore: what a person types after @bot, in either language
  { mode: "tasks", pattern: /^(?:t|задача|task)\s+/i },
]

export function parseInlineQuery(raw: string): { mode: InlineMode; text: string } {
  const query = raw.replace(/^\s+/, "")
  for (const { mode, pattern } of PREFIXES) {
    const match = query.match(pattern)
    if (match) return { mode, text: query.slice(match[0].length).trim() }
  }
  return { mode: "mixed", text: query.trim() }
}

/** Every word of the filter appears somewhere in the haystack (case-insensitive). */
const matches = (text: string, ...haystack: Array<string | null | undefined>): boolean => {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const hay = haystack.filter(Boolean).join(" ").toLowerCase()
  return words.every((word) => hay.includes(word))
}

/** Telegram wants result ids of at most 64 bytes. */
const resultId = (prefix: string, id: string): string => (Buffer.byteLength(`${prefix}:${id}`) <= 64 ? `${prefix}:${id}` : `${prefix}:${createHash("sha1").update(id).digest("hex")}`)

const deepLinkSafe = (payload: string): boolean => /^[A-Za-z0-9_-]{1,62}$/.test(payload)

export interface InlineDeps {
  api: TelegramApi
  port: GoraPort
  auth: TelegramAuth
  limiter: RateLimiter
  username: () => string
  /** The bot speaks the owner's Gora language, whatever the asker's Telegram language is. */
  ownerLocale: () => Locale
  /** Shortens callback data that is over 64 bytes. */
  cb: (data: string) => string
  log: (message: string) => void
}

export class InlineAnswers {
  constructor(private readonly deps: InlineDeps) {}

  async handle(query: InboundInline): Promise<void> {
    const t = textsFor(this.deps.ownerLocale())
    const { api, auth, limiter } = this.deps
    try {
      const user = auth.userFor(query.userId)
      if (!user) {
        // Not paired: nothing to show, and a button that opens the bot's chat with the instructions.
        await api.answerInlineQuery(query.id, [], { cacheTime: 1, isPersonal: true, button: { text: t("inline.connect"), startParameter: "connect" } })
        return
      }
      if (!limiter.take(`iq:${user.userId}`, RATE_LIMITS.userInlinePerMinute).ok) {
        await api.answerInlineQuery(query.id, [], { cacheTime: INLINE_CACHE_SECONDS, isPersonal: true })
        return
      }
      const { articles, nextOffset } = await this.build(user.role, query, t)
      await api.answerInlineQuery(query.id, articles, { cacheTime: INLINE_CACHE_SECONDS, isPersonal: true, nextOffset })
    } catch (error) {
      // A query that is too old (Telegram answers 400) or a failing read: nothing more to do for this one.
      this.deps.log(`inline query failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** The articles for a person with `role`. Exposed for tests. */
  async build(role: string, query: Pick<InboundInline, "query" | "offset">, t: BotText): Promise<{ articles: InlineArticle[]; nextOffset: string }> {
    const { port } = this.deps
    const { mode, text } = parseInlineQuery(query.query)
    const overview = mode === "agents" ? [] : visibleTo(role, await port.overview())
    const agents = mode === "mixed" || mode === "agents" ? (checkTelegramAction(role as never, "agent") ? await port.listAgents() : []) : []

    const privateIds = new Set(overview.filter((project) => project.visibility === "private").map((project) => project.id))
    const projectArticles = () => overview.filter((project) => matches(text, project.name)).map((project) => this.projectArticle(project, role, t))
    const agentArticles = () => agents.filter((agent) => matches(text, agent.name, agent.slug, agent.description)).map((agent) => this.agentArticle(agent, t))
    const taskArticles = (rows: TaskRow[]) => rows.filter((row) => matches(text, row.task.title, row.project.name, row.task.model, row.task.provider)).map((row) => this.taskArticle(row, role, t, privateIds.has(row.project.id)))

    if (mode === "mixed") {
      const articles = [
        ...projectArticles().slice(0, MIXED_CAPS.projects),
        ...agentArticles().slice(0, MIXED_CAPS.agents),
        ...taskArticles(taskRowsOf(overview, { active: true })).slice(0, MIXED_CAPS.tasks),
      ]
      return { articles: articles.slice(0, INLINE_PAGE_SIZE), nextOffset: "" }
    }
    const all = mode === "projects" ? projectArticles()
      : mode === "agents" ? agentArticles()
        // Active tasks first, then the recent finished ones.
        : [...taskArticles(taskRowsOf(overview, { active: true })), ...taskArticles(taskRowsOf(overview, { active: false })).slice(0, RECENT_TASKS_MAX)]
    const offset = Math.max(0, Number.parseInt(query.offset, 10) || 0)
    const page = all.slice(offset, offset + INLINE_PAGE_SIZE)
    return { articles: page, nextOffset: offset + INLINE_PAGE_SIZE < all.length ? String(offset + INLINE_PAGE_SIZE) : "" }
  }

  private link(payload: string): string { return `https://t.me/${this.deps.username()}?start=${payload}` }

  private projectArticle(project: { id: string; name: string; visibility: string; tasks: TaskRow["task"][] }, role: string, t: BotText): InlineArticle {
    const count = activeCount(project)
    // A chosen result is posted into any chat and read by everyone there: a private project's card carries no name,
    // only the link that opens it in the owner's own chat with the bot.
    if (project.visibility === "private") {
      return {
        id: resultId("p", project.id),
        title: `${t("kindIcon.project")} ${project.name}`,
        description: [t("inline.project", { count }), t("inline.private")].filter(Boolean).join(" · "),
        messageText: `${t("kindIcon.project")} ${t("projectCard.private")}`,
        ...(deepLinkSafe(`p_${project.id}`) ? { keyboard: [[{ text: `${t("icon.open")} ${t("inline.open")}`, url: this.link(`p_${project.id}`) }]] } : {}),
      }
    }
    const writer = checkTelegramAction(role as never, "task")
    const row: InlineKeyboardButton[] = []
    if (deepLinkSafe(`p_${project.id}`)) row.push({ text: `${t("icon.open")} ${t("inline.open")}`, url: this.link(`p_${project.id}`) })
    row.push({ text: `${t("icon.status")} ${t("projectCard.status")}`, callback_data: this.deps.cb(`ps:${project.id}`) })
    return {
      id: resultId("p", project.id),
      title: `${t("kindIcon.project")} ${project.name}`,
      description: [t("inline.project", { count }), project.visibility === "private" ? t("inline.private") : ""].filter(Boolean).join(" · "),
      messageText: writer ? t("inline.projectCard", { name: project.name, count }) : `${t("kindIcon.project")} ${project.name}\n${t("projectCard.tasks", { count })}`,
      keyboard: [row],
    }
  }

  private agentArticle(agent: { slug: string; name: string; description: string }, t: BotText): InlineArticle {
    const row: InlineKeyboardButton[] = deepLinkSafe(`a_${agent.slug}`) ? [{ text: `${t("icon.open")} ${t("inline.open")}`, url: this.link(`a_${agent.slug}`) }] : []
    return {
      id: resultId("a", agent.slug),
      title: `${t("kindIcon.agent")} ${agent.name}`,
      description: agent.description,
      messageText: t("inline.agentCard", { name: agent.name, description: agent.description, slug: agent.slug }),
      ...(row.length ? { keyboard: [row] } : {}),
    }
  }

  private taskArticle(row: TaskRow, role: string, t: BotText, inPrivateProject = false): InlineArticle {
    const details = taskDetails(t, row)
    if (inPrivateProject) {
      return {
        id: resultId("t", row.task.id),
        title: `${t("icon.tasks")} ${row.task.title}`,
        description: details,
        messageText: `${t("icon.tasks")} ${t("projectCard.private")}`,
        ...(deepLinkSafe(`t_${row.task.id}`) ? { keyboard: [[{ text: `${t("icon.open")} ${t("inline.open")}`, url: this.link(`t_${row.task.id}`) }]] } : {}),
      }
    }
    const buttons: InlineKeyboardButton[] = [{ text: `${t("icon.status")} ${t("tasksView.status")}`, callback_data: this.deps.cb(`ts:${row.task.id}`) }]
    // Stopping stays with the owner; the button only shows for a task that still runs.
    if (isActiveTask(row.task.status) && checkTelegramAction(role as never, "stop.any")) buttons.push({ text: `${t("icon.stop")} ${t("tasksView.stop")}`, callback_data: this.deps.cb(`tx:${row.task.id}`) })
    return {
      id: resultId("t", row.task.id),
      title: `${t("icon.tasks")} ${row.task.title}`,
      description: details,
      messageText: t("inline.taskCard", { title: row.task.title, details }),
      keyboard: [buttons],
    }
  }
}
