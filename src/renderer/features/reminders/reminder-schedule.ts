import { currentIntlLocale, translate } from "../../lib/i18n"

/** When to fire desktop notifications for the upcoming feed (pure, testable). */
export interface FeedItem { kind: "reminder" | "event"; id: string; title: string; notes: string | null; at: number; startAt?: number; alertMinutes?: number }

/** Notifications older than this are not shown late (the list still shows overdue reminders). */
export const LATE_GRACE_MS = 10 * 60_000

export const notificationKey = (item: Pick<FeedItem, "kind" | "id" | "at">) => `${item.kind}:${item.id}:${item.at}`

/** Items that are due now and were not shown yet. */
export function dueNow(items: readonly FeedItem[], now: number, fired: ReadonlySet<string>): FeedItem[] {
  return items.filter((item) => item.at <= now && item.at >= now - LATE_GRACE_MS && !fired.has(notificationKey(item)))
}

/** Milliseconds until the next item becomes due (null when none is ahead). */
export function nextDueIn(items: readonly FeedItem[], now: number, fired: ReadonlySet<string>): number | null {
  const ahead = items.filter((item) => item.at > now && !fired.has(notificationKey(item))).map((item) => item.at - now)
  return ahead.length ? Math.min(...ahead) : null
}

export function notificationText(item: FeedItem): { title: string; body: string } {
  if (item.kind === "event") {
    const time = new Date(item.startAt ?? item.at).toLocaleTimeString(currentIntlLocale(), { hour: "2-digit", minute: "2-digit" })
    const lead = item.alertMinutes ? translate("shell.reminders.notify.inMinutes", { n: item.alertMinutes }) : translate("shell.reminders.notify.now")
    return { title: item.title, body: `${translate("shell.reminders.notify.event", { lead, time })}${item.notes ? ` · ${item.notes.slice(0, 120)}` : ""}` }
  }
  return { title: translate("shell.reminders.notify.reminder"), body: item.notes ? `${item.title}\n${item.notes.slice(0, 160)}` : item.title }
}

/** Fired keys are remembered across reloads (bounded). */
export function loadFired(raw: string | null): Set<string> {
  try { const list = JSON.parse(raw ?? "[]"); return new Set(Array.isArray(list) ? list.filter((k) => typeof k === "string") : []) } catch { return new Set() }
}
export const saveFired = (fired: Set<string>) => JSON.stringify([...fired].slice(-300))

/** Repeat presets offered in the UI (values match the server's `recurrence` shorthands). */
export const REPEAT_OPTIONS = [
  { value: "none", labelKey: "shell.reminders.repeat.none" },
  { value: "daily", labelKey: "shell.reminders.repeat.daily" },
  { value: "weekdays", labelKey: "shell.reminders.repeat.weekdays" },
  { value: "weekly", labelKey: "shell.reminders.repeat.weekly" },
  { value: "monthly", labelKey: "shell.reminders.repeat.monthly" },
  { value: "yearly", labelKey: "shell.reminders.repeat.yearly" },
] as const

export type RepeatValue = (typeof REPEAT_OPTIONS)[number]["value"] | "custom"

/** Stored RRULE → the preset it came from ("custom" for anything hand-written). */
export function repeatFromRRule(rrule: string | null | undefined): RepeatValue {
  if (!rrule) return "none"
  const rule = rrule.replace(/^RRULE:/i, "").toUpperCase()
  const parts = Object.fromEntries(rule.split(";").map((p) => p.split("=") as [string, string]))
  const keys = Object.keys(parts).filter((k) => k !== "FREQ")
  if (parts.FREQ === "DAILY" && !keys.length) return "daily"
  if (parts.FREQ === "WEEKLY" && parts.BYDAY === "MO,TU,WE,TH,FR" && keys.length === 1) return "weekdays"
  if (parts.FREQ === "WEEKLY" && (keys.length === 0 || (keys.length === 1 && parts.BYDAY && !parts.BYDAY.includes(",")))) return "weekly"
  if (parts.FREQ === "MONTHLY" && !keys.length) return "monthly"
  if (parts.FREQ === "YEARLY" && !keys.length) return "yearly"
  return "custom"
}
