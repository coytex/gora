import {call, rpcPath} from '../native';
import {plural} from '../format';
import type {GoalSummary} from './goals';
import {EVERY_DAY} from './habits';

/**
 * 2.0.0-beta.18 «Рост» (desktop growth-view parity): goals with their habits underneath, loose habits, bad habits — one read
 * (`goals.growth({today})`, the PHONE's local day). Pure helpers here (filter by scope, meta line, schedule text, today line,
 * optimistic toggle), all unit-tested in __tests__/growth.test.ts. No zeros are ever rendered as text: a label is a fact or null.
 */
export type GrowthHabit = {
  id: string; name: string; color: string | null; dueToday: boolean; doneToday: boolean; streak: number;
  week: {date: string; weekday: number; scheduled: boolean; done: boolean}[];
  /** The last 35 days, oldest first, today last. */
  month: boolean[];
  /** Weekdays it is scheduled on (0 = Sunday). */
  scheduleDays: number[]; reminderTime: string | null; paused: boolean; sortOrder: number;
};
export type GrowthGoal = GoalSummary & {habits: GrowthHabit[]};
export type Growth = {goals: GrowthGoal[]; looseHabits: GrowthHabit[]; today: {done: number; total: number}};
export type GrowthFilter = 'active' | 'paused' | 'done';
/** The «Просто привычки» group id in move sheets. */
export const LOOSE = '__loose__';

/* ───────────── normalise ───────────── */
export function normalizeHabit(raw: Partial<GrowthHabit> & {id: string; name: string}): GrowthHabit {
  const days = Array.isArray(raw.scheduleDays) ? raw.scheduleDays.filter(day => Number.isInteger(day) && day >= 0 && day <= 6) : [];
  return {
    id: raw.id, name: (raw.name || '').trim() || 'Без названия', color: raw.color ?? null, dueToday: !!raw.dueToday, doneToday: !!raw.doneToday,
    streak: Number.isFinite(raw.streak) ? Math.max(0, Number(raw.streak)) : 0, week: Array.isArray(raw.week) ? raw.week : [], month: Array.isArray(raw.month) ? raw.month.map(Boolean) : [],
    scheduleDays: days.length ? [...new Set(days)].sort((a, b) => a - b) : EVERY_DAY, reminderTime: raw.reminderTime || null, paused: !!raw.paused, sortOrder: Number.isFinite(raw.sortOrder) ? Number(raw.sortOrder) : 0,
  };
}
export function normalizeGrowth(raw: unknown): Growth | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Partial<Growth>;
  const goals = Array.isArray(data.goals) ? data.goals : [], loose = Array.isArray(data.looseHabits) ? data.looseHabits : [];
  return {
    goals: goals.map(goal => ({...goal, habits: (Array.isArray(goal.habits) ? goal.habits : []).map(normalizeHabit)})),
    looseHabits: loose.map(normalizeHabit),
    today: {done: Math.max(0, data.today?.done ?? 0), total: Math.max(0, data.today?.total ?? 0)},
  };
}
/** Month cells with the week as a fallback (an older server may send only one). */
export const habitMonth = (habit: GrowthHabit): boolean[] => habit.month.length ? habit.month : habit.week.map(day => !!day?.done);
/**
 * The strip's cells (2.0.0-beta.20): `month` is the server's last 35 local days, oldest first, today last; each cell gets its
 * own local date (calendar arithmetic, never UTC), so «вчера» is index length − 2 in every timezone.
 */
export function stripDays(month: boolean[], now = new Date(), length = 35): {date: Date; ymd: string; done: boolean; today: boolean}[] {
  const values = month.slice(-length), padded = Array.from({length: Math.max(0, length - values.length)}, () => false).concat(values);
  return padded.map((done, index) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (length - 1 - index), 12);
    return {date, ymd: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`, done, today: index === length - 1};
  });
}
export const allHabits = (data: Growth): GrowthHabit[] => [...data.goals.flatMap(goal => goal.habits), ...data.looseHabits];

/* ───────────── filter ───────────── */
export type FilteredGrowth = {goals: GrowthGoal[]; loose: GrowthHabit[]};
/**
 * Активные: active goals with their running habits + running loose habits. На паузе: paused goals with all their habits, the
 * paused habits of active goals (the goal shown with only those) and paused loose habits. Завершённые: done + cancelled goals.
 */
export function applyFilter(data: Growth, filter: GrowthFilter): FilteredGrowth {
  if (filter === 'done') return {goals: data.goals.filter(goal => goal.status === 'done' || goal.status === 'cancelled'), loose: []};
  if (filter === 'active') return {goals: data.goals.filter(goal => goal.status === 'active').map(goal => ({...goal, habits: goal.habits.filter(habit => !habit.paused)})), loose: data.looseHabits.filter(habit => !habit.paused)};
  const goals: GrowthGoal[] = [];
  for (const goal of data.goals) {
    if (goal.status === 'paused') goals.push(goal);
    else if (goal.status === 'active') {const paused = goal.habits.filter(habit => habit.paused); if (paused.length) goals.push({...goal, habits: paused});}
  }
  return {goals, loose: data.looseHabits.filter(habit => habit.paused)};
}
/** One calm sentence for an empty filter; null when there is something to show. */
export function emptyLine(filter: GrowthFilter, view: FilteredGrowth): string | null {
  if (view.goals.length || view.loose.length) return null;
  if (filter === 'paused') return 'На паузе ничего нет — когда цель или привычку нужно отложить, они подождут здесь.';
  if (filter === 'done') return 'Завершённых целей пока нет. Доведите первую до конца — и здесь появится повод для праздника.';
  return 'Пока ни одной цели и привычки. Начните с одной ясной цели — остальное можно добавить потом.';
}

/* ───────────── labels ───────────── */
const WEEKDAYS: {day: number; label: string}[] = [{day: 1, label: 'пн'}, {day: 2, label: 'вт'}, {day: 3, label: 'ср'}, {day: 4, label: 'чт'}, {day: 5, label: 'пт'}, {day: 6, label: 'сб'}, {day: 0, label: 'вс'}];
/** «08:00» → «8:00»; anything unparsable comes back as is. */
export function formatReminder(time: string | null | undefined): string | null {
  if (!time) return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  return match ? `${Number(match[1])}:${match[2]}` : time;
}
/** Muted row text: null for every day without a reminder; «8:00»; «будни», «выходные» or «пн, ср, пт», each « · 8:00» when set. */
export function scheduleText(days: number[], reminderTime: string | null | undefined): string | null {
  const set = new Set(days), everyDay = set.size === 0 || EVERY_DAY.every(day => set.has(day)), reminder = formatReminder(reminderTime);
  let daysText: string | null = null;
  if (!everyDay) {
    if (set.size === 5 && [1, 2, 3, 4, 5].every(day => set.has(day))) daysText = 'будни';
    else if (set.size === 2 && set.has(6) && set.has(0)) daysText = 'выходные';
    else daysText = WEEKDAYS.filter(item => set.has(item.day)).map(item => item.label).join(', ');
  }
  return daysText && reminder ? `${daysText} · ${reminder}` : daysText ?? reminder;
}
export type TodayMeta = {text: string; fraction: number};
/** Masthead count: nothing due → null; nothing done → «2 на сегодня» (never «0 из N»); otherwise «1 из 2 сегодня» + fraction. */
export function todayMeta(today: {done: number; total: number}): TodayMeta | null {
  if (today.total <= 0) return null;
  if (today.done <= 0) return {text: `${today.total} на сегодня`, fraction: 0};
  const done = Math.min(today.done, today.total);
  return {text: `${done} из ${today.total} сегодня`, fraction: done / today.total};
}
/** «3 цели · 5 привычек» — zero parts left out; null when nothing. */
export function countsLine(goals: number, habits: number): string | null {
  const parts: string[] = [];
  if (goals > 0) parts.push(`${goals} ${plural(goals, 'цель', 'цели', 'целей')}`);
  if (habits > 0) parts.push(`${habits} ${plural(habits, 'привычка', 'привычки', 'привычек')}`);
  return parts.length ? parts.join(' · ') : null;
}
/** «42%» only once a goal has moved; null at zero, unknown or done. */
export const goalPercent = (progress: number | null | undefined): number | null => progress === null || progress === undefined || progress <= 0 ? null : Math.min(100, Math.round(progress));
/** «пн, 20 окт — отмечено» for a long-pressed strip cell. */
export function cellLabel(date: Date, done: boolean): string {
  return `${date.toLocaleDateString('ru-RU', {weekday: 'short', day: 'numeric', month: 'short'}).replace(/\./g, '')} — ${done ? 'отмечено' : 'без отметки'}`;
}
/** «12 дней без срывов · до 30 дней» for a bad habit; the goal part only when the owner set one. */
export function cleanMeta(cleanDays: number, nextMilestone: number, goalDays: number | null): string {
  const base = cleanDays > 0 ? `${plural(cleanDays, 'день', 'дня', 'дней')} без срывов` : 'первый день без срывов';
  const next = goalDays && goalDays > cleanDays ? goalDays : nextMilestone > cleanDays ? nextMilestone : 0;
  return next > 0 ? `${base} · до ${next} ${plural(next, 'дня', 'дней', 'дней')}` : base;
}

/* ───────────── optimistic toggle ───────────── */
/** Flip one habit's today mark in the cached page: done flag, last month / week cell, streak, today's count. */
export function applyGrowthToggle(data: Growth, habitId: string): Growth {
  let delta = 0;
  const flip = (habit: GrowthHabit): GrowthHabit => {
    if (habit.id !== habitId) return habit;
    const doneToday = !habit.doneToday;
    delta = habit.dueToday ? (doneToday ? 1 : -1) : 0;
    const month = habit.month.map((done, index) => index === habit.month.length - 1 ? doneToday : done);
    const week = habit.week.map((day, index) => index === habit.week.length - 1 ? {...day, done: doneToday} : day);
    return {...habit, doneToday, month, week, streak: Math.max(0, habit.streak + (doneToday ? 1 : -1))};
  };
  return {goals: data.goals.map(goal => ({...goal, habits: goal.habits.map(flip)})), looseHabits: data.looseHabits.map(flip), today: {...data.today, done: Math.max(0, Math.min(data.today.total, data.today.done + delta))}};
}
/** True when `habitId` is the last due habit still unchecked (its tick completes the day → confetti). */
export function isLastDue(data: Growth, habitId: string): boolean {
  const due = allHabits(data).filter(habit => habit.dueToday && !habit.paused);
  return due.length > 0 && due.every(habit => habit.doneToday || habit.id === habitId) && due.some(habit => habit.id === habitId && !habit.doneToday);
}

/* ───────────── api ───────────── */
export const growthApi = {
  path: (today: string) => rpcPath('goals.growth', {today}),
  /** A habit belongs to one goal, so linking moves it; `null` = «Просто привычки». */
  linkHabit: (habitId: string, goalId: string | null) => call<{habitId: string; goalId: string | null}>('goals.linkHabit', {habitId, goalId}, true),
};
