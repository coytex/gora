import {call, rpcPath} from '../native';
import {plural} from '../format';
import {toMs} from '../screens/life/shared';

/**
 * 2.0.0-beta.15 «Привычки»: typed helpers over habits.* (getGoodStatus / getBadStats with `includeInactive`, create, update,
 * setPaused, archive, reorder, delete, logToggle, relapseAdd / relapseDelete). Dates: the server works in YYYY-MM-DD strings
 * (its own local day); `habits.delete` is a hard delete, so the screen uses a deferred undo (hide → commit after the toast).
 */

/* ───────────── wire ───────────── */
export type HabitState = 'active' | 'paused' | 'archived';
/** habits row as it arrives inside getGoodStatus / getBadStats (schedule already parsed to weekday numbers, 0 = Sunday). */
export type HabitWire = {id: string; name: string; type?: string; color?: string | null; schedule?: number[] | string | null; reminderTime?: string | null; isActive?: number | boolean | null; archivedAt?: unknown;
  goalDays?: number | null; sortOrder?: number | null; frequency?: string | null; startedAt?: unknown; createdAt?: unknown};
export type GoodHabitWire = HabitWire & {streak: number; completedToday: boolean};
export type BadHabitWire = HabitWire & {elapsedSeconds: number; cleanDays: number; nextMilestone: number; milestones: number[]; relapseCount: number; lastRelapse?: {id: string; happenedAt?: unknown; note?: string | null} | null};
export type HabitLog = {id?: string; habitId: string; date: string; value?: number | null};
export type GoodStatus = {habits: GoodHabitWire[]; logs: HabitLog[]; today: string; from: string; days: number};

export type Habit = {id: string; name: string; type: 'good' | 'bad'; color: string | null; schedule: number[]; reminderTime: string | null; state: HabitState; goalDays: number | null; sortOrder: number};
export type GoodHabit = Habit & {type: 'good'; streak: number; completedToday: boolean; dueToday: boolean};
export type BadHabit = Habit & {type: 'bad'; elapsedSeconds: number; cleanDays: number; nextMilestone: number; milestones: number[]; relapseCount: number; lastRelapseAt: number | null};

export const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
export const WEEKDAYS_RU = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
/** Monday-first chips, values are the server's weekday numbers (0 = Sunday). */
export const WEEKDAY_CHIPS = [1, 2, 3, 4, 5, 6, 0].map(value => ({value, label: WEEKDAYS_RU[value]}));

export function parseSchedule(raw: unknown): number[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? (() => {try {return JSON.parse(raw) as unknown;} catch {return null;}})() : null;
  const days = Array.isArray(list) ? list.filter((value): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 6) : [];
  return days.length ? [...new Set(days)].sort((a, b) => a - b) : EVERY_DAY;
}
export function habitState(wire: Pick<HabitWire, 'isActive' | 'archivedAt'>): HabitState {
  if (wire.archivedAt) return 'archived';
  return wire.isActive === 0 || wire.isActive === false ? 'paused' : 'active';
}
const base = (wire: HabitWire): Habit => ({
  id: wire.id, name: (wire.name || '').trim() || 'Без названия', type: wire.type === 'bad' ? 'bad' : 'good', color: safeHabitColor(wire.color), schedule: parseSchedule(wire.schedule),
  reminderTime: wire.reminderTime || null, state: habitState(wire), goalDays: wire.goalDays ?? null, sortOrder: wire.sortOrder ?? 0,
});
/** `today` is the server's YYYY-MM-DD; `dueToday` = scheduled on that weekday and active. */
export function toGoodHabit(wire: GoodHabitWire, today: string): GoodHabit {
  const habit = base(wire), weekday = weekdayOf(today);
  return {...habit, type: 'good', streak: wire.streak ?? 0, completedToday: !!wire.completedToday, dueToday: habit.state === 'active' && habit.schedule.includes(weekday)};
}
export function toBadHabit(wire: BadHabitWire): BadHabit {
  return {...base(wire), type: 'bad', elapsedSeconds: wire.elapsedSeconds ?? 0, cleanDays: wire.cleanDays ?? 0, nextMilestone: wire.nextMilestone ?? 0, milestones: wire.milestones ?? [], relapseCount: wire.relapseCount ?? 0, lastRelapseAt: toMs(wire.lastRelapse?.happenedAt)};
}
/** React Native throws on unknown colour strings; the server also accepts CSS names, which we keep only when short and alphabetic. */
export const safeHabitColor = (value: string | null | undefined): string | null => value && /^(#[0-9a-f]{3,8}|[a-z]{3,20})$/i.test(value.trim()) ? value.trim() : null;

/* ───────────── dates (YYYY-MM-DD, no time zone games) ───────────── */
export const ymd = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
export function ymdToDate(value: string): Date {const [y, m, d] = value.split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1);}
export const shiftYmd = (value: string, days: number) => {const date = ymdToDate(value); date.setDate(date.getDate() + days); return ymd(date);};
export const weekdayOf = (value: string) => ymdToDate(value).getDay();

export type WeekDot = {date: string; weekday: number; scheduled: boolean; done: boolean; today: boolean};
/** The last 7 days (oldest → today) for the week-dots row: done / missed hollow / unscheduled faint. */
export function weekDots(logs: HabitLog[], habitId: string, schedule: number[], today: string): WeekDot[] {
  const done = new Set(logs.filter(log => log.habitId === habitId).map(log => log.date));
  return Array.from({length: 7}, (_, index) => {
    const date = shiftYmd(today, index - 6), weekday = weekdayOf(date);
    return {date, weekday, scheduled: schedule.includes(weekday), done: done.has(date), today: index === 6};
  });
}

/* ───────────── labels ───────────── */
/** «Каждый день» / «По будням» / «По выходным» / «Пн, Ср, Пт». */
export function scheduleLabel(schedule: number[]): string {
  const days = [...new Set(schedule)].sort((a, b) => a - b);
  if (days.length >= 7 || !days.length) return 'Каждый день';
  if (days.join() === '1,2,3,4,5') return 'По будням';
  if (days.join() === '0,6') return 'По выходным';
  return WEEKDAY_CHIPS.filter(chip => days.includes(chip.value)).map(chip => chip.label).join(', ');
}
/** «Серия 12 дней»: the streak in words, never a flame (area D ОП-2). */
export const streakWord = (streak: number) => `Серия ${streak} ${plural(streak, 'день', 'дня', 'дней')}`;
export const streakLabel = (streak: number) => streak > 0 ? `${streak} ${plural(streak, 'день', 'дня', 'дней')} подряд` : 'Серия не начата';
export const cleanLabel = (days: number) => days > 0 ? `${days} ${plural(days, 'день', 'дня', 'дней')} без срывов` : 'Первый день без срывов';
/** «ЧЧ:ММ» or null; accepts «9:5» → «09:05». */
export function normalizeTime(raw: string): string | null {
  const match = /^\s*(\d{1,2})[:.](\d{1,2})\s*$/.exec(raw);
  if (!match) return null;
  const hours = Number(match[1]), minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}
export const TIME_PRESETS = ['07:00', '08:00', '09:00', '12:00', '18:00', '20:00', '21:00'];
/** Toggle a weekday in a schedule; never leaves it empty (the server rejects an empty schedule). */
export function toggleWeekday(schedule: number[], weekday: number): number[] {
  const next = schedule.includes(weekday) ? schedule.filter(day => day !== weekday) : [...schedule, weekday];
  return next.length ? next.sort((a, b) => a - b) : schedule;
}

/* ───────────── api ───────────── */
export type HabitDraft = {name: string; type: 'good' | 'bad'; color: string | null; schedule: number[]; reminderTime: string | null; goalDays: number | null};
export const habitsApi = {
  goodPath: (days = 7) => rpcPath('habits.getGoodStatus', {days, includeInactive: true}),
  badPath: () => rpcPath('habits.getBadStats', {includeInactive: true}),
  create: (draft: HabitDraft) => call<HabitWire>('habits.create', {name: draft.name.trim(), type: draft.type, color: draft.color, schedule: draft.schedule, reminderTime: draft.reminderTime, goalDays: draft.goalDays}, true),
  update: (id: string, patch: Partial<HabitDraft>) => call<HabitWire>('habits.update', {id, ...patch}, true),
  setPaused: (id: string, paused: boolean) => call<HabitWire>('habits.setPaused', {id, paused}, true),
  archive: (id: string, archived: boolean) => call<HabitWire>('habits.archive', {id, archived}, true),
  reorder: (ids: string[]) => call<HabitWire[]>('habits.reorder', {ids}, true),
  /** Hard delete on the server — call only after the undo toast expired. */
  remove: (id: string) => call<{success: boolean}>('habits.delete', {id}, true),
  logToggle: (habitId: string, date: string) => call('habits.logToggle', {habitId, date}, true),
  relapseAdd: (habitId: string, note?: string) => call<{id: string}>('habits.relapseAdd', {habitId, ...(note ? {note} : {})}, true),
  relapseDelete: (id: string) => call('habits.relapseDelete', {id}, true),
  /** D15: the days marked in the last `days` days, the relapses and the comments of one habit. */
  logsPath: (habitId: string, today: string, days = 400) => rpcPath('habits.logsList', {habitId, from: shiftYmd(today, -days), to: today}),
  relapsesPath: (habitId: string) => rpcPath('habits.relapsesList', {habitId}),
  commentsPath: (habitId: string) => rpcPath('habits.commentsList', {habitId}),
  commentAdd: (habitId: string, body: string) => call<HabitComment>('habits.commentAdd', {habitId, body}, true),
  commentDelete: (id: string) => call('habits.commentDelete', {id}, true),
  /** One day, not only today: «Отметить» / «Снять» in the day sheet. */
  logDay: (habitId: string, date: string) => call('habits.logCompletion', {habitId, date}, true),
  unlogDay: (habitId: string, date: string) => call('habits.undoCompletion', {habitId, date}, true),
};
/** D15 rows of `habits.commentsList` and `habits.relapsesList` (dates arrive as ISO strings or epoch ms). */
export type HabitComment = {id: string; habitId: string; body: string; createdAt: unknown};
export type Relapse = {id: string; habitId: string; happenedAt: unknown; note?: string | null; trigger?: string | null};
