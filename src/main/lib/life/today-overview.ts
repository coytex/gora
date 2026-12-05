/**
 * One read for the Today home (desktop and phone): the "day as a whole" ring,
 * habit streaks with a week of dots, goals with a next step, people nudges
 * (follow-ups + dossier birthdays), three varied tips, the evening recap,
 * agents in flight and the weather at the owner's last phone location.
 *
 * The caller passes its own local day (`today`, `startMs`, `endMs`): the
 * server runs in UTC, so the server's own "today" is not the owner's.
 */
import { tm } from "../i18n"
import { and, asc, desc, eq, gte, isNull, isNotNull, lte } from "drizzle-orm"
import { getDatabase, getSqlite } from "../db"
import { isDemoMode } from "../demo"
import {
  boardColumns,
  boardMembers,
  boardTasks,
  boards,
  calendarEvents,
  chats,
  financeTransactions,
  projects,
  runs,
  diaryEntries,
  habitLogs,
  habits,
  people,
  reminders,
  subChats,
} from "../db/schema"
import { parsePersonProfile } from "../../../shared/person-profile"
import { HABIT_MILESTONES, computeStreak, shiftYmd } from "./dates"
import { diaryVisibilityConditions } from "./diary"
import { calendarTaskConditions } from "../boards/task-calendar"
import { DEFAULT_DIARY_SPACE_ID } from "./diary-workspace"
import { getTodayAdvice, type AdviceTip } from "./advice"
import { describeWeatherCode } from "./hub-device-tools"
import { getRunRegistry } from "../runs/registry"
import { getAgent } from "../gora-agents/store"
import { listGoals, nextGoalStep } from "./goals"
import { lastOwnerLocation } from "./owner-location"
import { AGENT_VIEWER, canSeeProject, type Viewer } from "../project-visibility"
import { photoUrlOf } from "./person-entities"
import { occurrencesBetween, recurrenceToRRule } from "../reminders/recurrence"
import { getReminderService } from "../reminders/service"
import { getLiabilityService } from "../finance/liabilities"
import { moduleOn } from "../modules/config"
import type { ModuleId } from "../../../shared/modules"

export type TodayOverviewInput = { today: string; startMs: number; endMs: number }

export type TodayTipAction =
  | { type: "open"; section: string; label: string }
  | { type: "remind"; label: string; title: string }
  | { type: "goal"; goalId: string; label: string }
  | { type: "person"; personId: string; label: string }

export type TodayTip = {
  id: string
  kind: "ai" | "goal" | "people" | "habit" | "diary" | "calendar"
  title: string
  body: string
  actions: TodayTipAction[]
}

export type TodayHabit = {
  id: string
  name: string
  color: string | null
  dueToday: boolean
  doneToday: boolean
  streak: number
  /** Oldest first, today last. */
  week: Array<{ date: string; weekday: number; scheduled: boolean; done: boolean }>
  /** The last 35 days, oldest first, today last: done on that day. */
  month: boolean[]
  /** Weekdays it is scheduled on (0 = Sunday). */
  scheduleDays: number[]
  reminderTime: string | null
  /** Paused (inactive, not archived); only listed when asked for. */
  paused: boolean
  sortOrder: number
}

export type TodayGoal = {
  id: string
  title: string
  color: string | null
  current: number
  target: number | null
  unit: string | null
  pct: number | null
  deadline: string | null
  daysLeft: number | null
  nextStep: string | null
  emoji: string | null
}

export type TodayOverview = {
  date: string
  weekday: number
  isWeekend: boolean
  ownerName: string | null
  weather: { place: string | null; temperatureC: number; conditions: string | null; minC: number | null; maxC: number | null; fetchedAt: string } | null
  ring: {
    habits: { done: number; total: number }
    tasks: { done: number; total: number }
    reminders: { done: number; total: number }
    done: number
    total: number
    pct: number | null
  }
  habits: TodayHabit[]
  /** A habit whose streak reached a milestone (3/7/14/30…) with today's tick. */
  milestone: { habitId: string; name: string; streak: number } | null
  goals: TodayGoal[]
  people: {
    followUps: Array<{ id: string; name: string; relationship: string; dueAt: string; overdueDays: number; photoUrl: string | null }>
    birthdays: Array<{ id: string; name: string; date: string; inDays: number; turns: number | null; photoUrl: string | null }>
  }
  tips: TodayTip[]
  recap: { habitsDone: number; tasksDone: number; remindersDone: number; diaryWritten: boolean }
  /** The latest diary entry's last written line (markdown stripped), for the home page. */
  lastDiary: { entryId: string; title: string; line: string; at: string; mood: number | null } | null
  agents: Array<{ runId: string; subChatId: string; chatId: string; title: string; provider: string; startedAt: number; agent: TodayAgentRef | null }>
  /** Top-level agent runs that finished today (newest first, ≤ 6). */
  agentsDone: Array<{ runId: string; subChatId: string; chatId: string; title: string; project: string | null; provider: string; status: string; finishedAt: number; agent: TodayAgentRef | null }>
  /** The next 7 days after today: reminders, calendar events, board tasks, finance payments (by time). */
  weekAhead: Array<{ kind: "reminder" | "event" | "task" | "payment"; id: string; title: string; at: string; allDay: boolean; amount: number | null; currency: string | null }>
  /** This calendar month's money per currency (minor units), plus the nearest payment; null without finance data. */
  money: { month: Array<{ currency: string; spent: number; income: number }>; balances: Array<{ currency: string; balance: number }>; nextPayment: { name: string; date: string; amount: number; currency: string; daysLeft: number } | null } | null
  /** Up to 3 people worth contacting: follow-ups, then birthdays, then the longest silence. */
  peopleSuggested: Array<{ id: string; name: string; relationship: string; photoUrl: string | null; reason: "followup" | "birthday" | "silence"; days: number | null }>
}

const DAY_MS = 86_400_000

function parseSchedule(raw: string | null | undefined): number[] {
  try {
    const parsed = JSON.parse(raw || "[0,1,2,3,4,5,6]")
    return Array.isArray(parsed) ? parsed.filter((n) => typeof n === "number") : [0, 1, 2, 3, 4, 5, 6]
  } catch {
    return [0, 1, 2, 3, 4, 5, 6]
  }
}

function weekdayOf(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

function ymdToUtcMs(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number)
  return Date.UTC(y, m - 1, d)
}

/** Old rule-tip copies cached as the day's AI tip before the slogans were removed. */
// i18n-ignore: regex over text produced by the rules/model
const LEGACY_TIP_TEXT = /^Осталось закрыть:|Один тик сейчас|Короткое сообщение считается|Заложи буфер|дают сигнал для аналитики|чтобы не обнулить/

/** The tip text normalised for duplicate detection. */
function fingerprint(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").slice(0, 8).join(" ")
}

// ── habits ───────────────────────────────────────────────────────────────

export function habitsForDay(today: string, options: { includePaused?: boolean } = {}): { habits: TodayHabit[]; milestone: TodayOverview["milestone"] } {
  const db = getDatabase()
  const good = db.select().from(habits)
    .where(options.includePaused ? and(eq(habits.type, "good"), isNull(habits.archivedAt)) : and(eq(habits.type, "good"), eq(habits.isActive, 1)))
    .orderBy(asc(habits.sortOrder), asc(habits.createdAt)).all()
  const from = shiftYmd(today, -400)
  const logs = db.select({ habitId: habitLogs.habitId, date: habitLogs.date }).from(habitLogs)
    .where(and(gte(habitLogs.date, from), lte(habitLogs.date, today))).all()
  const byHabit = new Map<string, Set<string>>()
  for (const log of logs) {
    const set = byHabit.get(log.habitId) ?? new Set<string>()
    set.add(log.date)
    byHabit.set(log.habitId, set)
  }
  const todayWeekday = weekdayOf(today)
  let milestone: TodayOverview["milestone"] = null
  const out = good.map((h) => {
    const schedule = parseSchedule(h.schedule)
    const dates = byHabit.get(h.id) ?? new Set<string>()
    const doneToday = dates.has(today)
    const streak = computeStreak(dates, today)
    const paused = h.isActive !== 1
    if (!paused && doneToday && streak >= 3 && HABIT_MILESTONES.includes(streak) && (!milestone || streak > milestone.streak)) {
      milestone = { habitId: h.id, name: h.name, streak }
    }
    const week = Array.from({ length: 7 }, (_, i) => {
      const date = shiftYmd(today, i - 6)
      const weekday = weekdayOf(date)
      return { date, weekday, scheduled: schedule.includes(weekday), done: dates.has(date) }
    })
    const month = Array.from({ length: 35 }, (_, i) => dates.has(shiftYmd(today, i - 34)))
    return {
      id: h.id, name: h.name, color: h.color, dueToday: !paused && schedule.includes(todayWeekday), doneToday, streak, week, month,
      scheduleDays: schedule, reminderTime: h.reminderTime ?? null, paused, sortOrder: h.sortOrder,
    }
  })
  // Due first, then done ones; unscheduled-today habits last.
  out.sort((a, b) => Number(b.dueToday) - Number(a.dueToday) || Number(a.doneToday) - Number(b.doneToday) || b.streak - a.streak)
  return { habits: out, milestone }
}

// ── goals ────────────────────────────────────────────────────────────────

/** The next step of a goal without steps (see `nextGoalStep`). */
export function goalNextStep(goal: { description: string | null; currentValue: number; targetValue: number | null; unit: string | null; deadline: Date | null }, nowMs: number): string | null {
  return nextGoalStep(goal, [], nowMs)
}

function goalsForDay(nowMs: number): TodayGoal[] {
  return listGoals({ status: "active" }, nowMs).map((g) => ({
    id: g.id, title: g.title, color: g.color, current: g.currentValue, target: g.targetValue, unit: g.unit, pct: g.progress,
    deadline: g.deadline ? new Date(g.deadline).toISOString() : null, daysLeft: g.daysLeft, nextStep: g.nextStep,
    emoji: g.emoji,
  })).sort((a, b) => (a.daysLeft ?? 1e9) - (b.daysLeft ?? 1e9))
}

// ── people ───────────────────────────────────────────────────────────────

/** Days until the next MM-DD from `today` (0 = today) and the age it brings, when the year is known. */
export function nextBirthday(raw: string, today: string): { date: string; inDays: number; turns: number | null } | null {
  const full = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/)
  const short = raw.trim().match(/^(?:--)?(\d{2})-(\d{2})$/)
  const dotted = raw.trim().match(/^(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?$/)
  let year: number | null = null, month: number, day: number
  if (full) { year = Number(full[1]); month = Number(full[2]); day = Number(full[3]) }
  else if (short) { month = Number(short[1]); day = Number(short[2]) }
  else if (dotted) { day = Number(dotted[1]); month = Number(dotted[2]); year = dotted[3] ? Number(dotted[3]) : null }
  else return null
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const [ty] = today.split("-").map(Number)
  const todayMs = ymdToUtcMs(today)
  let nextYear = ty
  let next = Date.UTC(nextYear, month - 1, day)
  if (next < todayMs) { nextYear += 1; next = Date.UTC(nextYear, month - 1, day) }
  const date = new Date(next).toISOString().slice(0, 10)
  return { date, inDays: Math.round((next - todayMs) / DAY_MS), turns: year ? nextYear - year : null }
}

/** Relationships the home page may nudge about (closeness order). Exes and partners are never suggested. */
const SUGGESTABLE_RELATIONS = ["family", "friend", "work"] as const
/** Tags that exclude a person: blocked / deceased / «не общаться» anywhere in the tag; an exact «ex»/«бывший». */
// i18n-ignore: regex over text produced by the rules/model
const NEVER_SUGGEST_TAG = /(^|[^\p{L}])(не\s*общаться|не\s*предлагать|blocked|заблокирован\p{L}*|deceased|умер\p{L}*|покойн\p{L}*)($|[^\p{L}])|^(ex|бывш\p{L}*)$/iu

/** Pure: may the home page suggest this person at all? */
export function suggestable(person: { relationship: string; tags: string[]; hideFromHome?: boolean }): boolean {
  if (person.hideFromHome) return false
  if (person.relationship === "self" || person.relationship === "ex" || person.relationship === "romantic") return false
  return !person.tags.some((t) => NEVER_SUGGEST_TAG.test(t.trim()))
}

function closeness(relationship: string): number {
  const i = (SUGGESTABLE_RELATIONS as readonly string[]).indexOf(relationship)
  return i < 0 ? SUGGESTABLE_RELATIONS.length : i
}

function parseTags(raw: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(raw || "[]")
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : []
  } catch {
    return []
  }
}

function peopleForDay(today: string, endMs: number, nowMs: number): TodayOverview["people"] & { ownerName: string | null } {
  const rows = getDatabase().select({
    id: people.id, name: people.name, relationship: people.relationship, profile: people.profile, nextFollowUpAt: people.nextFollowUpAt, photoAssetId: people.photoAssetId, tags: people.tags,
  }).from(people).all()
  let ownerName: string | null = null
  const followUps: TodayOverview["people"]["followUps"] = []
  const birthdays: TodayOverview["people"]["birthdays"] = []
  for (const p of rows) {
    if (p.relationship === "self") {
      ownerName = p.name.trim().split(/\s+/)[0] || null
      continue
    }
    const profile = parsePersonProfile(p.profile)
    if (!suggestable({ relationship: p.relationship, tags: parseTags(p.tags), hideFromHome: profile.hideFromHome })) continue
    if (p.nextFollowUpAt && p.nextFollowUpAt.getTime() <= endMs) {
      followUps.push({
        id: p.id, name: p.name, relationship: p.relationship, dueAt: p.nextFollowUpAt.toISOString(),
        overdueDays: Math.max(0, Math.floor((nowMs - p.nextFollowUpAt.getTime()) / DAY_MS)),
        photoUrl: photoUrlOf(p.photoAssetId),
      })
    }
    const birthday = profile.birthday
    const next = birthday ? nextBirthday(birthday, today) : null
    if (next && next.inDays <= 14) birthdays.push({ id: p.id, name: p.name, ...next, photoUrl: photoUrlOf(p.photoAssetId) })
  }
  followUps.sort((a, b) => closeness(a.relationship) - closeness(b.relationship) || b.overdueDays - a.overdueDays)
  birthdays.sort((a, b) => a.inDays - b.inDays)
  return { ownerName, followUps, birthdays }
}

// ── tips ─────────────────────────────────────────────────────────────────

/**
 * Three different tips: the hub's AI tip (unless it repeats a rule tip), a
 * goal step and a people nudge; the rest of the rule tips fill the gaps.
 */
export function pickTips(input: {
  aiTip: AdviceTip | null
  ruleTips: AdviceTip[]
  goals: TodayGoal[]
  people: TodayOverview["people"]
}): TodayTip[] {
  const out: TodayTip[] = []
  const seen = new Set<string>()
  const push = (tip: TodayTip) => {
    const key = fingerprint(tip.body)
    if (!key || seen.has(key) || out.some((t) => t.kind === tip.kind)) return
    seen.add(key)
    out.push(tip)
  }
  const ruleKeys = new Set(input.ruleTips.map((t) => fingerprint(t.body)))
  if (input.aiTip && !ruleKeys.has(fingerprint(input.aiTip.body)) && !LEGACY_TIP_TEXT.test(input.aiTip.body)) {
    push({
      id: input.aiTip.id, kind: "ai", title: tm("srvLife.today.tipOfDay"), body: input.aiTip.body,
      actions: [
        ...(input.aiTip.section ? [{ type: "open" as const, section: input.aiTip.section, label: tm("srvLife.today.actionDo") }] : []),
        { type: "remind", label: tm("srvLife.today.remindLater"), title: input.aiTip.body.slice(0, 120) },
      ],
    })
  }
  // Only a goal with a concrete next step is worth a tip.
  const goal = input.goals.find((g) => g.nextStep)
  if (goal) {
    push({
      id: `goal-${goal.id}`, kind: "goal", title: tm("srvLife.today.goalStepTitle"),
      body: tm("srvLife.today.goalStepBody", { title: goal.title, step: goal.nextStep }),
      actions: [
        { type: "goal", goalId: goal.id, label: tm("srvLife.today.goalOpen") },
        { type: "remind", label: tm("srvLife.today.remindLater"), title: tm("srvLife.today.goalRemindTitle", { title: goal.title }) },
      ],
    })
  }
  const birthday = input.people.birthdays[0]
  const followUp = input.people.followUps[0]
  if (birthday && birthday.inDays <= 7) {
    const when = birthday.inDays === 0 ? tm("srvLife.today.whenToday") : birthday.inDays === 1 ? tm("srvLife.today.whenTomorrow") : tm("srvLife.today.whenInDays", { count: birthday.inDays })
    push({
      id: `birthday-${birthday.id}`, kind: "people", title: tm("srvLife.today.birthdayTitle"),
      body: tm("srvLife.today.birthdayBody", { name: birthday.name, when, turns: birthday.turns ? tm("srvLife.today.birthdayTurns", { turns: birthday.turns }) : "" }),
      actions: [
        { type: "person", personId: birthday.id, label: tm("srvLife.today.actionDo") },
        { type: "remind", label: tm("srvLife.today.remindLater"), title: tm("srvLife.today.birthdayRemind", { name: birthday.name }) },
      ],
    })
  } else if (followUp) {
    const more = input.people.followUps.length - 1
    push({
      id: `followup-${followUp.id}`, kind: "people", title: tm("srvLife.today.followUpTitle"),
      body: tm("srvLife.today.followUpBody", { names: `${followUp.name}${more > 0 ? ` ${tm("srvLife.advice.andMore", { count: more })}` : ""}` }),
      actions: [
        { type: "person", personId: followUp.id, label: tm("srvLife.today.actionDo") },
        { type: "remind", label: tm("srvLife.today.remindLater"), title: tm("srvLife.today.followUpRemind", { name: followUp.name }) },
      ],
    })
  }
  for (const tip of input.ruleTips) {
    if (out.length >= 3) break
    if (tip.kind === "people" || tip.kind === "goal") continue
    push({
      id: tip.id, kind: tip.kind === "ai" ? "habit" : tip.kind, title: tip.title, body: tip.body,
      actions: [
        ...(tip.section ? [{ type: "open" as const, section: tip.section, label: tm("srvLife.today.actionDo") }] : []),
        { type: "remind", label: tm("srvLife.today.remindLater"), title: tip.title },
      ],
    })
  }
  return out.slice(0, 3)
}

// ── tasks, reminders, diary, agents ──────────────────────────────────────

function boardTasksForDay(startMs: number, endMs: number): { done: number; total: number } {
  const rows = getDatabase().select({ completed: boardTasks.completed }).from(boardTasks)
    .innerJoin(boards, eq(boardTasks.boardId, boards.id))
    .innerJoin(boardColumns, eq(boardTasks.columnId, boardColumns.id))
    .leftJoin(boardMembers, eq(boardTasks.assigneeId, boardMembers.id))
    .where(and(
      ...calendarTaskConditions(),
      gte(boardTasks.dueDate, new Date(startMs)), lte(boardTasks.dueDate, new Date(endMs)),
    )).all()
  return { done: rows.filter((r) => r.completed === 1).length, total: rows.length }
}

function remindersForDay(startMs: number, endMs: number): { done: number; total: number } {
  const rows = getDatabase().select({ id: reminders.id, status: reminders.status, dueAt: reminders.dueAt, completedAt: reminders.completedAt })
    .from(reminders).all()
  let done = 0, total = 0
  for (const r of rows) {
    const completedToday = r.completedAt != null && r.completedAt.getTime() >= startMs && r.completedAt.getTime() <= endMs
    const dueToday = r.status === "open" && r.dueAt.getTime() >= startMs && r.dueAt.getTime() <= endMs
    if (completedToday) { done += 1; total += 1 } else if (dueToday) total += 1
  }
  return { done, total }
}

function diaryWrittenToday(startMs: number, endMs: number): boolean {
  try {
    return !!getDatabase().select({ id: diaryEntries.id }).from(diaryEntries)
      // Same visibility as the diary list and its streak: no trash, no other spaces.
      .where(and(...diaryVisibilityConditions({ spaceId: DEFAULT_DIARY_SPACE_ID }), gte(diaryEntries.createdAt, new Date(startMs)), lte(diaryEntries.createdAt, new Date(endMs))))
      .limit(1).get()
  } catch {
    return false
  }
}

/** The system agent a conversation belongs to (a chat with an agent): its name and icon, shown instead of the hidden project «Агенты». */
export interface TodayAgentRef { id: string; name: string; icon: string | null; color: string | null }

function agentOfChat(chat: { kind: string | null; agentId?: string | null } | undefined): TodayAgentRef | null {
  if (chat?.kind !== "agent" || !chat.agentId) return null
  try {
    const agent = getAgent(chat.agentId)
    return agent ? { id: agent.id, name: agent.name, icon: agent.icon, color: agent.color } : null
  } catch {
    return null
  }
}

function activeAgents(): TodayOverview["agents"] {
  try {
    const db = getDatabase()
    // Hub (assistant) conversations are not agent work.
    const runs = getRunRegistry().listActive().filter((r) => !r.parentRunId && !isHubChatId(r.chatId))
    if (runs.length === 0) return []
    return runs.slice(0, 8).map((run) => {
      const sub = db.select({ name: subChats.name }).from(subChats).where(eq(subChats.id, run.subChatId)).get()
      const chat = db.select({ name: chats.name, kind: chats.kind, agentId: chats.agentId }).from(chats).where(eq(chats.id, run.chatId)).get()
      return {
        runId: run.id, subChatId: run.subChatId, chatId: run.chatId, provider: run.provider, agent: agentOfChat(chat),
        title: sub?.name?.trim() || chat?.name?.trim() || tm("srvLife.untitled"),
        startedAt: run.startedAt ?? run.acceptedAt,
      }
    })
  } catch {
    return []
  }
}

/** Pure: the last meaningful line of a markdown/plain text, without markup (≤ 200 chars). */
export function lastMeaningfulLine(text: string): string | null {
  // Headings are titles, not something the owner wrote about the day.
  const lines = text.split("\n").filter((l) => !/^\s{0,3}#{1,6}\s/.test(l)).map((l) => l
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]*)(\|[^\]]*)?\]\]/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
    .replace(/[*_`~]+/g, "")
    .trim())
    .filter((l) => l.length >= 3 && !/^[-=_*]{3,}$/.test(l))
  const line = lines.at(-1)
  if (!line) return null
  return line.length > 200 ? `${line.slice(0, 197).trimEnd()}…` : line
}

function lastDiaryLine(): TodayOverview["lastDiary"] {
  try {
    const rows = getDatabase().select({
      id: diaryEntries.id, title: diaryEntries.title, content: diaryEntries.content, contentMarkdown: diaryEntries.contentMarkdown,
      spaceId: diaryEntries.spaceId, mood: diaryEntries.mood, createdAt: diaryEntries.createdAt, updatedAt: diaryEntries.updatedAt,
    }).from(diaryEntries).where(and(isNull(diaryEntries.deletedAt), eq(diaryEntries.spaceId, "diary-default")))
      .orderBy(desc(diaryEntries.updatedAt)).limit(5).all()
    for (const row of rows) {
      const line = lastMeaningfulLine(row.contentMarkdown || row.content || "")
      if (line) return { entryId: row.id, title: row.title, line, at: (row.updatedAt ?? row.createdAt ?? new Date()).toISOString(), mood: row.mood }
    }
    return null
  } catch {
    return null
  }
}

// ── week ahead, money, people, finished agents ────────────────────────────

function weekAhead(endMs: number, isOn: (id: ModuleId) => boolean): TodayOverview["weekAhead"] {
  const from = endMs + 1
  const to = endMs + 7 * DAY_MS
  const out: TodayOverview["weekAhead"] = []
  try {
    for (const item of getReminderService().upcoming({ from, to })) {
      if (item.kind === "reminder") out.push({ kind: "reminder", id: item.id, title: item.title, at: new Date(item.at).toISOString(), allDay: false, amount: null, currency: null })
    }
  } catch { /* reminders missing */ }
  if (isOn("calendar")) try {
    for (const e of getDatabase().select().from(calendarEvents).where(lte(calendarEvents.startAt, new Date(to))).all()) {
      let rule: string | null = null
      try { rule = e.recurrence ? recurrenceToRRule(e.recurrence) : null } catch { rule = null }
      for (const at of occurrencesBetween(rule, e.startAt.getTime(), from, to, "UTC", 20)) {
        out.push({ kind: "event", id: e.id, title: e.title, at: new Date(at).toISOString(), allDay: e.allDay === 1, amount: null, currency: null })
      }
    }
  } catch { /* calendar missing */ }
  if (isOn("boards")) try {
    for (const t of getDatabase().select({ id: boardTasks.id, title: boardTasks.title, dueDate: boardTasks.dueDate }).from(boardTasks)
      .innerJoin(boards, eq(boardTasks.boardId, boards.id))
      .innerJoin(boardColumns, eq(boardTasks.columnId, boardColumns.id))
      .leftJoin(boardMembers, eq(boardTasks.assigneeId, boardMembers.id))
      .where(and(...calendarTaskConditions(), eq(boardTasks.completed, 0),
        gte(boardTasks.dueDate, new Date(from)), lte(boardTasks.dueDate, new Date(to)))).all()) {
      out.push({ kind: "task", id: t.id, title: t.title, at: t.dueDate!.toISOString(), allDay: true, amount: null, currency: null })
    }
  } catch { /* boards missing */ }
  if (isOn("finance")) try {
    for (const p of getLiabilityService().overview({ days: 8 }).upcoming) {
      const at = Date.parse(`${p.date}T12:00:00Z`)
      if (at >= from - DAY_MS / 2 && at <= to) out.push({ kind: "payment", id: p.id, title: p.name, at: new Date(at).toISOString(), allDay: true, amount: p.amount, currency: p.currency })
    }
  } catch { /* finance missing */ }
  return out.sort((a, b) => a.at.localeCompare(b.at)).slice(0, 40)
}

function moneyThisMonth(today: string): TodayOverview["money"] {
  const month = new Map<string, { currency: string; spent: number; income: number }>()
  try {
    const [y, m] = today.split("-").map(Number)
    const start = new Date(y, m - 1, 1)
    const currencyOf = new Map<string, string>()
    for (const a of getSqlite().prepare(`SELECT id, currency FROM finance_accounts`).all() as Array<{ id: string; currency: string }>) currencyOf.set(a.id, a.currency)
    const rows = getDatabase().select({ type: financeTransactions.type, amount: financeTransactions.amount, accountId: financeTransactions.accountId })
      .from(financeTransactions).where(and(isNull(financeTransactions.deletedAt), gte(financeTransactions.date, start))).all()
    for (const r of rows) {
      const currency = (r.accountId && currencyOf.get(r.accountId)) || "RUB"
      const b = month.get(currency) ?? { currency, spent: 0, income: 0 }
      if (r.type === "expense") b.spent += r.amount
      if (r.type === "income") b.income += r.amount
      month.set(currency, b)
    }
  } catch (error) {
    console.warn("[today] month money failed:", error instanceof Error ? error.message : error)
  }
  let next: { name: string; date: string; amount: number; currency: string; daysLeft: number; overdue: boolean } | null = null
  try {
    const upcoming = getLiabilityService().overview({ days: 31 }).upcoming
    next = upcoming.find((u) => !u.overdue) ?? upcoming[0] ?? null
  } catch (error) {
    console.warn("[today] next payment failed:", error instanceof Error ? error.message : error)
  }
  const balances: Array<{ currency: string; balance: number }> = []
  try {
    const rows = getSqlite().prepare(`SELECT currency, SUM(balance) AS balance FROM finance_accounts WHERE deleted_at IS NULL AND archived_at IS NULL GROUP BY currency`).all() as Array<{ currency: string | null; balance: number | null }>
    for (const r of rows) if (r.balance) balances.push({ currency: r.currency || "RUB", balance: Number(r.balance) })
  } catch (error) {
    console.warn("[today] balances failed:", error instanceof Error ? error.message : error)
  }
  const spentOrEarned = [...month.values()].filter((b) => b.spent || b.income)
  if (spentOrEarned.length === 0 && !next && balances.length === 0) return null
  return {
    month: spentOrEarned,
    balances,
    nextPayment: next ? { name: next.name, date: next.date, amount: next.amount, currency: next.currency, daysLeft: next.daysLeft } : null,
  }
}

function peopleSuggested(dayPeople: TodayOverview["people"], nowMs: number): TodayOverview["peopleSuggested"] {
  const out: TodayOverview["peopleSuggested"] = []
  const seen = new Set<string>()
  for (const f of dayPeople.followUps) {
    if (out.length >= 3) break
    seen.add(f.id)
    out.push({ id: f.id, name: f.name, relationship: f.relationship, photoUrl: f.photoUrl, reason: "followup", days: f.overdueDays })
  }
  for (const b of dayPeople.birthdays) {
    if (out.length >= 3 || seen.has(b.id) || b.inDays > 7) continue
    seen.add(b.id)
    out.push({ id: b.id, name: b.name, relationship: "", photoUrl: b.photoUrl, reason: "birthday", days: b.inDays })
  }
  if (out.length < 3) {
    try {
      // «Days since contact» only for close relations (family, friends, work), never exes.
      const rows = getDatabase().select({ id: people.id, name: people.name, relationship: people.relationship, importance: people.importance, lastContactAt: people.lastContactAt, photoAssetId: people.photoAssetId, tags: people.tags, profile: people.profile })
        .from(people).where(isNotNull(people.lastContactAt)).all()
        .filter((p) => !seen.has(p.id) && (SUGGESTABLE_RELATIONS as readonly string[]).includes(p.relationship)
          && suggestable({ relationship: p.relationship, tags: parseTags(p.tags), hideFromHome: parsePersonProfile(p.profile).hideFromHome }))
        .sort((a, b) => closeness(a.relationship) - closeness(b.relationship) || (b.importance - a.importance) || (a.lastContactAt!.getTime() - b.lastContactAt!.getTime()))
      for (const p of rows) {
        if (out.length >= 3) break
        const days = Math.floor((nowMs - p.lastContactAt!.getTime()) / DAY_MS)
        if (days < 14) continue
        out.push({ id: p.id, name: p.name, relationship: p.relationship, photoUrl: photoUrlOf(p.photoAssetId), reason: "silence", days })
      }
    } catch { /* people missing */ }
  }
  return out
}

function agentsDoneToday(startMs: number, viewer: Viewer = AGENT_VIEWER): TodayOverview["agentsDone"] {
  try {
    const db = getDatabase()
    const rows = db.select({ id: runs.id, subChatId: runs.subChatId, chatId: runs.chatId, provider: runs.provider, status: runs.status, finishedAt: runs.finishedAt, parentRunId: runs.parentRunId })
      .from(runs).where(and(isNull(runs.parentRunId), gte(runs.finishedAt, startMs))).orderBy(desc(runs.finishedAt)).limit(100).all()
    const out: TodayOverview["agentsDone"] = []
    const seenSub = new Set<string>()
    for (const r of rows) {
      if (out.length >= 6 || !r.subChatId || seenSub.has(r.subChatId) || !r.finishedAt) continue
      seenSub.add(r.subChatId)
      const chat = db.select({ name: chats.name, projectId: chats.projectId, kind: chats.kind, agentId: chats.agentId }).from(chats).where(eq(chats.id, r.chatId)).get()
      if (chat?.kind === "hub") continue
      // Private projects exist only for the owner's devices (the default viewer is not the owner).
      if (chat?.projectId && !canSeeProject(viewer, chat.projectId, db)) continue
      const sub = db.select({ name: subChats.name }).from(subChats).where(eq(subChats.id, r.subChatId)).get()
      // A conversation with an agent hangs off one hidden project: it is listed under the agent's name, not under that project.
      const agent = agentOfChat(chat)
      const project = chat?.projectId && !agent ? db.select({ name: projects.name }).from(projects).where(eq(projects.id, chat.projectId)).get() : null
      out.push({
        runId: r.id, subChatId: r.subChatId, chatId: r.chatId, provider: r.provider, status: r.status, finishedAt: r.finishedAt, agent,
        title: sub?.name?.trim() || chat?.name?.trim() || tm("srvLife.untitled"), project: project?.name ?? null,
      })
    }
    return out
  } catch {
    return []
  }
}

function isHubChatId(chatId: string): boolean {
  try {
    return getDatabase().select({ kind: chats.kind }).from(chats).where(eq(chats.id, chatId)).get()?.kind === "hub"
  } catch {
    return false
  }
}

// ── weather ──────────────────────────────────────────────────────────────

let weatherCache: { key: string; at: number; value: TodayOverview["weather"] } | null = null

async function weatherNow(): Promise<TodayOverview["weather"]> {
  const location = lastOwnerLocation()
  if (!location) return null
  // Demo mode: a canned forecast; the seeded location is never sent out.
  if (isDemoMode()) {
    return { place: location.place, temperatureC: 18, conditions: describeWeatherCode(1), minC: 12, maxC: 21, fetchedAt: new Date().toISOString() }
  }
  const key = `${location.lat.toFixed(2)},${location.lon.toFixed(2)}`
  if (weatherCache && weatherCache.key === key && Date.now() - weatherCache.at < 30 * 60_000) return weatherCache.value
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${location.lat}&longitude=${location.lon}&timezone=auto&forecast_days=1`
      + "&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min"
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) })
    if (!response.ok) return weatherCache?.value ?? null
    const data = (await response.json()) as { current?: { temperature_2m: number; weather_code: number }; daily?: { temperature_2m_max: number[]; temperature_2m_min: number[] } }
    if (!data.current) return null
    const value = {
      place: location.place, temperatureC: Math.round(data.current.temperature_2m), conditions: describeWeatherCode(data.current.weather_code),
      minC: data.daily?.temperature_2m_min?.[0] != null ? Math.round(data.daily.temperature_2m_min[0]) : null,
      maxC: data.daily?.temperature_2m_max?.[0] != null ? Math.round(data.daily.temperature_2m_max[0]) : null,
      fetchedAt: new Date().toISOString(),
    }
    weatherCache = { key, at: Date.now(), value }
    return value
  } catch {
    return weatherCache?.value ?? null
  }
}

// ── overview ─────────────────────────────────────────────────────────────

/** Tip kinds by the module whose data they talk about. */
const TIP_MODULE: Partial<Record<TodayTip["kind"], ModuleId>> = { goal: "growth", habit: "growth", people: "people", diary: "spaces", calendar: "calendar" }

/** The Today home. Parts that belong to a module that is off are empty (their data stays, they come back with the module). */
export async function getTodayOverview(input: TodayOverviewInput, nowMs: number = Date.now(), viewer: Viewer = AGENT_VIEWER, isOn: (id: ModuleId) => boolean = moduleOn): Promise<TodayOverview> {
  const { today, startMs, endMs } = input
  const { habits: dayHabits, milestone } = isOn("growth") ? habitsForDay(today) : { habits: [], milestone: null }
  const due = dayHabits.filter((h) => h.dueToday)
  const habitRing = { done: due.filter((h) => h.doneToday).length, total: due.length }
  const tasks = isOn("boards") ? boardTasksForDay(startMs, endMs) : { done: 0, total: 0 }
  const reminderRing = remindersForDay(startMs, endMs)
  const done = habitRing.done + tasks.done + reminderRing.done
  const total = habitRing.total + tasks.total + reminderRing.total
  const dayGoals = isOn("growth") ? goalsForDay(nowMs) : []
  const { ownerName, ...dayPeople } = isOn("people") ? peopleForDay(today, endMs, nowMs) : { ownerName: null, followUps: [], birthdays: [] }
  let advice: ReturnType<typeof getTodayAdvice> | null = null
  try { advice = getTodayAdvice() } catch { advice = null }
  const weekday = weekdayOf(today)
  const diaryWritten = isOn("spaces") && diaryWrittenToday(startMs, endMs)
  return {
    date: today,
    weekday,
    isWeekend: weekday === 0 || weekday === 6,
    ownerName,
    weather: await weatherNow(),
    ring: { habits: habitRing, tasks, reminders: reminderRing, done, total, pct: total > 0 ? Math.round((done / total) * 100) : null },
    habits: dayHabits,
    milestone,
    goals: dayGoals,
    people: dayPeople,
    // Today's entry exists: the «write to keep the streak» tip would be wrong.
    tips: pickTips({ aiTip: advice?.aiTip ?? null, ruleTips: (advice?.tips ?? []).filter((t) => !(diaryWritten && t.kind === "diary") && !(TIP_MODULE[t.kind] && !isOn(TIP_MODULE[t.kind]!))), goals: dayGoals, people: dayPeople }),
    recap: {
      habitsDone: dayHabits.filter((h) => h.doneToday).length,
      tasksDone: tasks.done,
      remindersDone: reminderRing.done,
      diaryWritten,
    },
    lastDiary: isOn("spaces") ? lastDiaryLine() : null,
    agentsDone: agentsDoneToday(startMs, viewer),
    weekAhead: weekAhead(endMs, isOn),
    money: isOn("finance") ? moneyThisMonth(today) : null,
    peopleSuggested: isOn("people") ? peopleSuggested(dayPeople, nowMs) : [],
    agents: activeAgents(),
  }
}
