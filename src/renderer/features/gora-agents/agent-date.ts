import { formatDate, translate } from "../../lib/i18n"

const startOfDay = (time: number | Date): number => { const d = new Date(time); d.setHours(0, 0, 0, 0); return d.getTime() }

/** A conversation's date in the list: «14:05» today, «вчера», «28 ноя» this year, «28.11.2025» before. */
export function agentChatDate(updatedAt: number, now: number = Date.now()): string {
  if (!updatedAt) return ""
  const today = startOfDay(now)
  const day = startOfDay(updatedAt)
  if (day === today) return formatDate(updatedAt, { hour: "2-digit", minute: "2-digit" })
  if (day === startOfDay(today - 12 * 3_600_000)) return translate("goraAgents.page.yesterday")
  if (new Date(updatedAt).getFullYear() === new Date(now).getFullYear()) return formatDate(updatedAt, { day: "numeric", month: "short" }).replace(/\.$/, "")
  return formatDate(updatedAt, { day: "2-digit", month: "2-digit", year: "numeric" })
}
