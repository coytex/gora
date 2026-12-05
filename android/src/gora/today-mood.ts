/**
 * 2.0.0-beta.15: ported VERBATIM from the desktop (`src/shared/today-mood.ts`) so the desktop and the phone say the same thing.
 * Do not edit here: port changes.
 */
/**
 * The words of the Today home: greeting, the one-line mood of the day, the
 * evening recap and praise. Pure functions over `diary.todayOverview`, shared
 * so the desktop and the phone say the same thing.
 */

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

export function greeting(hour: number, name?: string | null): string {
  const base = { night: "Доброй ночи", morning: "Доброе утро", day: "Добрый день", evening: "Добрый вечер" }[dayPart(hour)]
  return name?.trim() ? `${base}, ${name.trim()}` : base
}

export function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10, mod100 = n % 100
  if (mod10 === 1 && mod100 !== 11) return one
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few
  return many
}

/**
 * The one line under the greeting: the most important FACT of the moment, or
 * null when there is nothing worth saying (show nothing — never a slogan).
 */
export function moodLine(input: MoodInput): string | null {
  if (input.birthdayToday) return `Сегодня день рождения: ${input.birthdayToday}`
  if (input.milestone) return `${input.milestone.streak} ${plural(input.milestone.streak, "день", "дня", "дней")} подряд: «${input.milestone.name}»`
  if (input.ring.total > 0 && input.ring.done >= input.ring.total) return "Всё на сегодня сделано"
  if (input.eventsLeft > 0 && input.nextEventTime) {
    return input.eventsLeft === 1
      ? `Сегодня ещё одно событие, в ${input.nextEventTime}`
      : `Сегодня ещё ${input.eventsLeft} ${plural(input.eventsLeft, "событие", "события", "событий")}, ближайшее в ${input.nextEventTime}`
  }
  if (input.followUpName) {
    const more = input.followUps - 1
    return more > 0 ? `Ждут ответа: ${input.followUpName} и ещё ${more}` : `Ждёт ответа: ${input.followUpName}`
  }
  return null
}

/** "Сегодня ты: ✓ 3 привычки, ✓ 2 задачи" — null when nothing is done yet. */
export function recapLine(recap: { habitsDone: number; tasksDone: number; remindersDone: number; diaryWritten: boolean }): string | null {
  const parts: string[] = []
  if (recap.habitsDone) parts.push(`✓ ${recap.habitsDone} ${plural(recap.habitsDone, "привычка", "привычки", "привычек")}`)
  if (recap.tasksDone) parts.push(`✓ ${recap.tasksDone} ${plural(recap.tasksDone, "задача", "задачи", "задач")}`)
  if (recap.remindersDone) parts.push(`✓ ${recap.remindersDone} ${plural(recap.remindersDone, "напоминание", "напоминания", "напоминаний")}`)
  if (recap.diaryWritten) parts.push("✓ запись в дневнике")
  return parts.length ? `Сегодня ты: ${parts.join(", ")}` : null
}

const ALL_DONE_PRAISE = [
  "Все привычки на сегодня — есть. Красиво.",
  "Идеальный день по привычкам. Так и держать.",
  "Всё отмечено. Ты сегодня в форме.",
  "Полный круг. Завтра будет легче.",
]

/** A stable praise line for the day (same text across re-renders). */
export function praiseLine(seed: string): string {
  let hash = 0
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return ALL_DONE_PRAISE[hash % ALL_DONE_PRAISE.length]!
}

export function streakMilestoneLine(name: string, streak: number): string {
  return `🔥 ${streak} ${plural(streak, "день", "дня", "дней")} подряд — «${name}»`
}
