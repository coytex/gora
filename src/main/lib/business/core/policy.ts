/**
 * When may the business agent answer a customer message? Pure functions of the settings, the chat's state and the
 * clock: no I/O, so every rule is unit-tested without Telegram.
 */
import type { BusinessAway, BusinessSchedule, BusinessSettings } from "./settings"

export interface ChatState {
  customerId: string
  blocked: boolean
  /** The agent is quiet in this chat until then (owner took over, or a handover). */
  pausedUntil: number | null
  /** When the owner was last active: the newest message he wrote in any chat of the connection. */
  lastOwnerAt: number | null
}

export type SkipReason = "disabled" | "no-reply-right" | "blocked" | "denied" | "not-allowed" | "paused" | "owner-around"

const MINUTE = 60_000

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

/** Local weekday (0 = Sunday) and minutes since midnight in `timezone`; null for a timezone the runtime does not know. */
export function localParts(at: number, timezone: string): { day: number; minutes: number } | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at))
    const get = (type: string) => parts.find((part) => part.type === type)?.value ?? ""
    const day = WEEKDAYS[get("weekday")]
    if (day === undefined) return null
    return { day, minutes: Number(get("hour")) * 60 + Number(get("minute")) }
  } catch { return null }
}

const toMinutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/** Is `at` inside the working hours? An overnight range (22:00-06:00) belongs to the day it starts on. An unknown timezone counts as «inside» (the agent stays quiet). */
export function insideWorkingHours(schedule: BusinessSchedule, at: number): boolean {
  const local = localParts(at, schedule.timezone)
  if (!local) return true
  const from = toMinutes(schedule.from)
  const to = toMinutes(schedule.to)
  if (from === to) return schedule.days.includes(local.day)
  if (from < to) return schedule.days.includes(local.day) && local.minutes >= from && local.minutes < to
  // Overnight: the evening part belongs to the listed day, the morning part to the day after it.
  if (local.minutes >= from) return schedule.days.includes(local.day)
  return local.minutes < to && schedule.days.includes((local.day + 6) % 7)
}

/** The «away» rule: is the owner to be treated as offline in this chat right now? */
export function ownerIsAway(away: BusinessAway, lastOwnerAt: number | null, now: number): boolean {
  if (away.manualOffline) return true
  const conditions: boolean[] = []
  if (away.idleMinutes !== null) conditions.push(lastOwnerAt === null || now - lastOwnerAt >= away.idleMinutes * MINUTE)
  if (away.schedule) conditions.push(!insideWorkingHours(away.schedule, now))
  if (!conditions.length) return false
  return away.combine === "all" ? conditions.every(Boolean) : conditions.some(Boolean)
}

export type Decision = { answer: true } | { answer: false; reason: SkipReason }

/**
 * May this chat be served at all (stored and answered), apart from timing? Agent on, connection active, reply right,
 * not blocked, not denied, allowed. A chat that fails this is never stored: the agent is not working for it.
 */
export function servable(input: { settings: BusinessSettings; tgEnabled: boolean; canReply: boolean; blocked: boolean; customerId: string }): Decision {
  const { settings } = input
  if (!settings.enabled || !input.tgEnabled) return { answer: false, reason: "disabled" }
  if (!input.canReply) return { answer: false, reason: "no-reply-right" }
  if (input.blocked) return { answer: false, reason: "blocked" }
  if (settings.denyIds.includes(input.customerId)) return { answer: false, reason: "denied" }
  if (settings.allowIds.length && !settings.allowIds.includes(input.customerId)) return { answer: false, reason: "not-allowed" }
  return { answer: true }
}

/**
 * The earliest moment after `now` at which the «away» rule turns true, or null when it does not within `until`
 * (or is true already). Candidates are the idle deadline and the working-hours boundaries; the rule itself decides.
 */
export function nextAwayAt(away: BusinessAway, lastOwnerAt: number | null, now: number, until: number): number | null {
  if (ownerIsAway(away, lastOwnerAt, now)) return null
  const candidates: number[] = []
  if (away.idleMinutes !== null && lastOwnerAt !== null) candidates.push(lastOwnerAt + away.idleMinutes * MINUTE)
  if (away.schedule) {
    const local = localParts(now, away.schedule.timezone)
    if (local) for (let day = 0; day <= 8; day++) for (const target of [toMinutes(away.schedule.from), toMinutes(away.schedule.to)]) candidates.push(now + (target - local.minutes + day * 1440) * MINUTE)
  }
  for (const at of candidates.filter((value) => value > now && value <= until).sort((a, b) => a - b)) if (ownerIsAway(away, lastOwnerAt, at)) return at
  return null
}

export function decide(input: { settings: BusinessSettings; tgEnabled: boolean; canReply: boolean; chat: ChatState; now: number }): Decision {
  const { settings, chat, now } = input
  const served = servable({ settings, tgEnabled: input.tgEnabled, canReply: input.canReply, blocked: chat.blocked, customerId: chat.customerId })
  if (!served.answer) return served
  if (chat.pausedUntil !== null && chat.pausedUntil > now) return { answer: false, reason: "paused" }
  if (settings.mode === "away" && !ownerIsAway(settings.away, chat.lastOwnerAt, now)) return { answer: false, reason: "owner-around" }
  return { answer: true }
}

/**
 * Topics the agent must never handle by itself: money, legal threats, credentials, anger. A cheap deterministic
 * net under the model's own judgement (the prompt says the same): a match means «hand over», no model call.
 * i18n-ignore: patterns over what customers write (Russian and English), not interface text.
 */
// i18n-ignore: patterns over customer input
const SENSITIVE = [
  /\b(refund|chargeback|invoice|payment|pay\s*me|bank\s*card|card\s*number|iban|swift|lawyer|attorney|lawsuit|sue\b|court|police|fraud|scam|password|passcode|one-time code|otp)\b/i,
  // i18n-ignore: patterns over customer input
  /(возврат|верни(те)?\s+деньги|оплат|плат[её]ж|счёт\s+на|счет\s+на|реквизит|номер\s+карты|карт[аыу]\s+\d|юрист|адвокат|(?:^|[^а-яё])(?:суд|суда|суду|судом|суде|суды|судов|иск|иска|иску|иском)(?![а-яё])|судебн|полици|мошенник|обман|жалоб|претензи|парол|код\s+из\s+смс|одноразов\w+\s+код|угрож|убью)/i,
]

export function looksSensitive(text: string): boolean {
  return SENSITIVE.some((pattern) => pattern.test(text))
}
