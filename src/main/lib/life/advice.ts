/**
 * Minimal "AI советы" for the Today strip.
 *
 * The full feature is nightly AI Analytics (Life tab) with mood indices
 * + one concrete recommendation. Gora ships a lighter slice: deterministic
 * tips from today's digest, plus an optional one-shot LLM tip cached per day.
 *
 * Does not touch chat_modes / Default personality.
 */
import { tm } from "../i18n"
import { and, gte, lte } from "drizzle-orm"
import { getDatabase } from "../db"
import { kv } from "../db/kv"
import { calendarEvents, goals, people } from "../db/schema"
import { toYmd } from "./dates"
import { buildTodayDigest } from "./habits"
import { oneShotLlm } from "./hub-llm"

export type AdviceTipKind =
  | "habit"
  | "people"
  | "goal"
  | "diary"
  | "calendar"
  | "ai"

export type AdviceTip = {
  id: string
  kind: AdviceTipKind
  title: string
  body: string
  /** Dashboard section to jump to when the tip is actionable */
  section?: "habits" | "people" | "goals" | "diary" | "calendar" | "today"
}

export type TodayAdvice = {
  date: string
  tips: AdviceTip[]
  aiTip: AdviceTip | null
  source: "rules" | "rules+ai"
}

const AI_TIP_KEY_PREFIX = "advice_ai_tip:"

function readCachedAiTip(date: string): AdviceTip | null {
  try {
    const parsed = kv.getJson<AdviceTip>(`${AI_TIP_KEY_PREFIX}${date}`)
    if (!parsed?.body) return null
    return {
      id: parsed.id || `ai-${date}`,
      kind: "ai",
      title: parsed.title || tm("srvLife.advice.tipOfDay"),
      body: parsed.body,
      section: parsed.section,
    }
  } catch {
    return null
  }
}

function writeCachedAiTip(date: string, tip: AdviceTip) {
  try {
    kv.setJson(`${AI_TIP_KEY_PREFIX}${date}`, tip)
  } catch {
    // ignore cache write failures
  }
}

/**
 * Until 2026-10 the "AI" tip silently fell back to canned rule text (no model
 * ever ran on the server). Those cached copies are not advice: drop them.
 * Returns how many rows were removed.
 */
export function purgeStaleAdviceCache(): number {
  try {
    const rows = kv.listPrefix(AI_TIP_KEY_PREFIX)
    const stale = rows.filter((r) => {
      try {
        const body = String((JSON.parse(r.value || "{}") as { body?: string }).body ?? "")
        return !body || STALE_TIP_TEXT.test(body)
      } catch {
        return true
      }
    })
    for (const r of stale) kv.remove(r.key)
    return stale.length
  } catch {
    return 0
  }
}

/** Canned fallback / rule-tip sentences that were cached as "AI" tips. */
// i18n-ignore: prompt sent to the AI model / regex over stored tips
const STALE_TIP_TEXT = /^\(local\)|^Осталось закрыть:|Один тик сейчас|Короткое сообщение считается|Заложи буфер|дают сигнал для аналитики|чтобы не обнулить/

function followUpNames(): string[] {
  try {
    const db = getDatabase()
    return db
      .select({ name: people.name })
      .from(people)
      .where(lte(people.nextFollowUpAt, new Date()))
      .all()
      .map((p) => p.name)
      .filter(Boolean)
  } catch {
    return []
  }
}

function activeGoalTitles(): string[] {
  try {
    const db = getDatabase()
    return db
      .select({ title: goals.title, status: goals.status, deletedAt: goals.deletedAt })
      .from(goals)
      .all()
      .filter((g) => g.status === "active" && !g.deletedAt)
      .map((g) => g.title)
      .filter(Boolean)
  } catch {
    return []
  }
}

function todayEventTitles(): string[] {
  try {
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    const end = new Date()
    end.setHours(23, 59, 59, 999)
    const db = getDatabase()
    return db
      .select({ title: calendarEvents.title })
      .from(calendarEvents)
      .where(
        and(
          gte(calendarEvents.startAt, start),
          lte(calendarEvents.startAt, end),
        ),
      )
      .all()
      .map((e) => e.title)
      .filter(Boolean)
  } catch {
    return []
  }
}

function buildRuleTips(input: {
  habitsDue: Array<{ name: string }>
  diaryStreak: number
  followUps: string[]
  goals: string[]
  events: string[]
}): AdviceTip[] {
  const tips: AdviceTip[] = []

  if (input.habitsDue.length > 0) {
    const names = input.habitsDue
      .slice(0, 3)
      .map((h) => h.name)
      .join(", ")
    const extra =
      input.habitsDue.length > 3 ? ` (+${input.habitsDue.length - 3})` : ""
    tips.push({
      id: "habit-due",
      kind: "habit",
      title: tm("srvLife.advice.habitsTitle"),
      body: tm("srvLife.advice.habitsBody", { names: `${names}${extra}` }),
      section: "habits",
    })
  }

  if (input.followUps.length > 0) {
    const names = input.followUps.slice(0, 2).join(", ")
    const extra =
      input.followUps.length > 2 ? ` ${tm("srvLife.advice.andMore", { count: input.followUps.length - 2 })}` : ""
    tips.push({
      id: "people-followup",
      kind: "people",
      title: tm("srvLife.advice.peopleTitle"),
      body: tm("srvLife.advice.peopleBody", { names: `${names}${extra}` }),
      section: "people",
    })
  }

  if (input.goals.length > 0) {
    tips.push({
      id: "goal-nudge",
      kind: "goal",
      title: tm("srvLife.advice.goalTitle"),
      body: tm("srvLife.advice.goalBody", { title: input.goals[0] }),
      section: "goals",
    })
  }

  if (input.diaryStreak > 0 && input.diaryStreak < 3) {
    tips.push({
      id: "diary-streak-start",
      kind: "diary",
      title: tm("srvLife.advice.diaryTitle"),
      body: tm("srvLife.advice.diaryStreakShort", { count: input.diaryStreak }),
      section: "diary",
    })
  } else if (input.diaryStreak >= 3) {
    tips.push({
      id: "diary-streak-keep",
      kind: "diary",
      title: tm("srvLife.advice.diaryTitle"),
      body: tm("srvLife.advice.diaryStreakLong", { count: input.diaryStreak }),
      section: "diary",
    })
  } else {
    tips.push({
      id: "diary-start",
      kind: "diary",
      title: tm("srvLife.advice.diaryTitle"),
      body: tm("srvLife.advice.diaryStart"),
      section: "diary",
    })
  }

  if (input.events.length > 0) {
    tips.push({
      id: "calendar-focus",
      kind: "calendar",
      title: tm("srvLife.advice.calendarTitle"),
      body: tm("srvLife.advice.calendarBody", { events: input.events.slice(0, 2).join(", ") }),
      section: "calendar",
    })
  }

  // Cap so Today stays scannable — AI tip is separate.
  return tips.slice(0, 3)
}

function digestContextBlock(): string {
  const digest = buildTodayDigest()
  const followUps = followUpNames()
  const goalTitles = activeGoalTitles()
  const events = todayEventTitles()
  return JSON.stringify(
    {
      habitsDue: digest.habitsDue.map((h) => h.name),
      diaryStreak: digest.diaryStreak,
      followUpsDue: followUps,
      activeGoals: goalTitles.slice(0, 5),
      eventsToday: events.slice(0, 5),
    },
    null,
    2,
  )
}

/**
 * Synchronous Today advice: rule tips + cached AI tip (if any).
 */
export function getTodayAdvice(): TodayAdvice {
  const date = toYmd()
  let digest: ReturnType<typeof buildTodayDigest>
  try {
    digest = buildTodayDigest()
  } catch {
    digest = { habitsDue: [], diaryStreak: 0 }
  }

  const tips = buildRuleTips({
    habitsDue: digest.habitsDue,
    diaryStreak: digest.diaryStreak ?? 0,
    followUps: followUpNames(),
    goals: activeGoalTitles(),
    events: todayEventTitles(),
  })
  const aiTip = readCachedAiTip(date)

  return {
    date,
    tips,
    aiTip,
    source: aiTip ? "rules+ai" : "rules",
  }
}

/**
 * Generate (or regenerate) the single recommendation via LLM.
 * Falls back to a synthesized tip from rules when no API key / offline.
 */
export async function refreshAiAdviceTip(): Promise<TodayAdvice> {
  const date = toYmd()
  const context = digestContextBlock()
  // i18n-ignore: prompt sent to the AI model / regex over stored tips
  const system = `Ты — личный life-коуч Gora. По данным дня пользователя дай ОДНУ конкретную рекомендацию на сегодня/завтра.
Правила:
- 1–2 коротких предложения на русском
- без списков, без заголовков, без «как ИИ»
- опирайся только на факты из JSON; не выдумывай события
- actionable и мягко, без нравоучений, без мотивационных лозунгов и общих фраз — только конкретика из данных
- не повторяй очевидное («закрой привычки», «напиши в дневник») — это уже показано отдельно; найди неочевидную связь в данных
Ответ — только текст рекомендации.`

  let body = ""
  try {
    body = (await oneShotLlm({ system, user: context })).trim()
  } catch {
    body = ""
  }

  // Keep tip short
  if (body.length > 320) body = `${body.slice(0, 300).trim()}…`

  // No LLM answer: no AI tip. Copying a rule tip here showed the same
  // sentence twice on Today.
  if (!body) return getTodayAdvice()

  const tip: AdviceTip = {
    id: `ai-${date}`,
    kind: "ai",
    title: tm("srvLife.advice.tipOfDay"),
    body,
  }
  writeCachedAiTip(date, tip)

  const base = getTodayAdvice()
  return { ...base, aiTip: tip, source: "rules+ai" }
}
