/**
 * The words of the Today home: greeting, the one-line mood of the day, the
 * evening recap and praise. Pure functions over `diary.todayOverview`, shared
 * so the desktop and the phone say the same thing.
 */

import { translateRu } from "./i18n/default-translate"
import type { Translate } from "./i18n"
import { plural } from "./plural"

export type DayPart = "night" | "morning" | "day" | "evening"

export type MoodInput = {
  hour: number
  isWeekend: boolean
  ring: { done: number; total: number; habits: { done: number; total: number } }
  eventsLeft: number
  /** "HH:mm" of the next not-yet-started event today. */
  nextEventTime?: string | null
  followUps: number
  /** Name of the most overdue person to write to. */
  followUpName?: string | null
  birthdayToday: string | null
  topGoal: string | null
  milestone: { name: string; streak: number } | null
}

export function dayPart(hour: number): DayPart {
  if (hour < 5) return "night"
  if (hour < 12) return "morning"
  if (hour < 18) return "day"
  return "evening"
}

export function greeting(hour: number, name?: string | null, t: Translate = translateRu): string {
  const base = t(`shared.mood.greeting.${dayPart(hour)}`)
  return name?.trim() ? t("shared.mood.withName", { greeting: base, name: name.trim() }) : base
}

// plural() lives in ./plural; re-exported so existing imports keep working
export { plural }

/**
 * The one line under the greeting: the most important FACT of the moment, or
 * null when there is nothing worth saying (show nothing — never a slogan).
 */
export function moodLine(input: MoodInput, t: Translate = translateRu): string | null {
  if (input.birthdayToday) return t("shared.mood.birthday", { name: input.birthdayToday })
  if (input.milestone) return t("shared.mood.streak", { count: input.milestone.streak, name: input.milestone.name })
  if (input.ring.total > 0 && input.ring.done >= input.ring.total) return t("shared.mood.allDone")
  if (input.eventsLeft > 0 && input.nextEventTime) {
    return input.eventsLeft === 1
      ? t("shared.mood.oneEvent", { time: input.nextEventTime })
      : t("shared.mood.events", { count: input.eventsLeft, time: input.nextEventTime })
  }
  if (input.followUpName) {
    const more = input.followUps - 1
    return more > 0 ? t("shared.mood.waitingMany", { name: input.followUpName, more }) : t("shared.mood.waitingOne", { name: input.followUpName })
  }
  return null
}

/** "Today you did: ✓ 3 habits, ✓ 2 tasks" — null when nothing is done yet. */
export function recapLine(recap: { habitsDone: number; tasksDone: number; remindersDone: number; diaryWritten: boolean }, t: Translate = translateRu): string | null {
  const parts: string[] = []
  if (recap.habitsDone) parts.push(t("shared.mood.recap.habits", { count: recap.habitsDone }))
  if (recap.tasksDone) parts.push(t("shared.mood.recap.tasks", { count: recap.tasksDone }))
  if (recap.remindersDone) parts.push(t("shared.mood.recap.reminders", { count: recap.remindersDone }))
  if (recap.diaryWritten) parts.push(t("shared.mood.recap.diary"))
  return parts.length ? t("shared.mood.recap.line", { parts: parts.join(", ") }) : null
}

const ALL_DONE_PRAISE = ["a", "b", "c", "d"] as const

/** A stable praise line for the day (same text across re-renders). */
export function praiseLine(seed: string, t: Translate = translateRu): string {
  let hash = 0
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return t(`shared.mood.praise.${ALL_DONE_PRAISE[hash % ALL_DONE_PRAISE.length]!}`)
}

export function streakMilestoneLine(name: string, streak: number, t: Translate = translateRu): string {
  return t("shared.mood.milestone", { count: streak, name })
}
