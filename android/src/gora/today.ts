import {call} from '../native';
import {toMs} from '../screens/life/shared';
import {resyncNotifications, timeZone} from './life';
import {dayPart, plural, type DayPart} from './today-mood';

/**
 * 2.0.0-beta.15 «Главная» = desktop Today: one read `diary.todayOverview({today, startMs, endMs})` for the whole day.
 * The server runs in UTC, so the PHONE's local day is passed; server dates may arrive as ISO strings or epoch ms and are
 * normalised with `toMs` where the UI needs numbers. Pure helpers here mirror `renderer/features/dashboard/today/today-helpers.ts`.
 */

/* ───────────── types (mirror src/main/lib/life/today-overview.ts) ───────────── */
export type TipAction =
  | {type: 'open'; section: string; label: string}
  | {type: 'remind'; label: string; title: string}
  | {type: 'goal'; goalId: string; label: string}
  | {type: 'person'; personId: string; label: string};
export type TipKind = 'ai' | 'goal' | 'people' | 'habit' | 'diary' | 'calendar';
export type Tip = {id: string; kind: TipKind; title: string; body: string; actions: TipAction[]};
export type TodayHabit = {id: string; name: string; color: string | null; dueToday: boolean; doneToday: boolean; streak: number; week: {date: string; weekday: number; scheduled: boolean; done: boolean}[]; /** last 35 days, oldest first, today last */ month: boolean[]};
export type TodayGoal = {id: string; title: string; color: string | null; current: number; target: number | null; unit: string | null; pct: number | null; deadline: unknown; daysLeft: number | null; nextStep: string | null; emoji: string | null};
export type RingCounts = {done: number; total: number};
export type TodayRing = {habits: RingCounts; tasks: RingCounts; reminders: RingCounts; done: number; total: number; pct: number | null};
export type TodayFollowUp = {id: string; name: string; relationship: string; dueAt: unknown; overdueDays: number; photoUrl?: string | null};
export type TodayBirthday = {id: string; name: string; date: string; inDays: number; turns: number | null; photoUrl?: string | null};
export type TodayAgent = {runId: string; subChatId: string; chatId: string; title: string; provider: string; startedAt: unknown};
/** A top-level agent run that finished today (server today-20261024-v3). */
export type TodayAgentDone = {runId: string; subChatId: string; chatId: string; title: string; project: string | null; provider: string; status: string; finishedAt: unknown};
/** The latest diary entry's last written line, markdown stripped. */
export type TodayDiary = {entryId: string; title: string; line: string; at: unknown; mood: number | null};
export type PeopleReason = 'followup' | 'birthday' | 'silence';
export type TodaySuggestedPerson = {id: string; name: string; relationship: string; photoUrl: string | null; reason: PeopleReason; days: number | null};
export type WeekAheadItem = {kind: 'reminder' | 'event' | 'task' | 'payment'; id: string; title: string; at: unknown; allDay: boolean; amount: number | null; currency: string | null};
export type TodayMoney = {month: {currency: string; spent: number; income: number}[]; /** v6: account balances, non-zero only */ balances?: {currency: string; balance: number}[]; nextPayment: {name: string; date: unknown; amount: number; currency: string; daysLeft: number} | null};
export type TodayOverview = {
  date: string; weekday: number; isWeekend: boolean; ownerName: string | null;
  weather: {place: string | null; temperatureC: number; conditions: string | null; minC: number | null; maxC: number | null; fetchedAt: unknown} | null;
  ring: TodayRing; habits: TodayHabit[]; milestone: {habitId: string; name: string; streak: number} | null; goals: TodayGoal[];
  people: {followUps: TodayFollowUp[]; birthdays: TodayBirthday[]};
  tips: Tip[]; recap: {habitsDone: number; tasksDone: number; remindersDone: number; diaryWritten: boolean}; agents: TodayAgent[];
  /** 2.0.0-beta.15 journal page fields; empty on a server before today-20261024-v3. */
  lastDiary: TodayDiary | null; agentsDone: TodayAgentDone[]; peopleSuggested: TodaySuggestedPerson[]; weekAhead: WeekAheadItem[]; money: TodayMoney | null;
};

/* ───────────── input ───────────── */
export type TodayInput = {today: string; startMs: number; endMs: number};
/** YYYY-MM-DD of the PHONE's local day. */
export function toYmd(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
/** Local midnight … next midnight − 1 ms, plus the local day — what `diary.todayOverview` wants. */
export function todayInput(now = new Date()): TodayInput {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return {today: toYmd(now), startMs: start.getTime(), endMs: start.getTime() + 86400000 - 1};
}
/** An older server has no `diary.todayOverview` → NOT_FOUND / BAD_REQUEST: the home falls back to the simple blocks. */
export function isUnsupported(error: string, status: number): boolean {
  return status === 404 || /NOT_FOUND|BAD_REQUEST|No "query"|not found/i.test(error);
}

/** Defensive copy: arrays always present, numbers finite — an older server shape must never crash the hero. */
export function normalizeOverview(raw: Partial<TodayOverview> | null | undefined): TodayOverview | null {
  if (!raw || typeof raw !== 'object' || !raw.ring) return null;
  const counts = (value: Partial<RingCounts> | undefined): RingCounts => ({done: Number(value?.done) || 0, total: Number(value?.total) || 0});
  const habits = counts(raw.ring.habits), tasks = counts(raw.ring.tasks), reminders = counts(raw.ring.reminders);
  const total = Number.isFinite(raw.ring.total) ? raw.ring.total : habits.total + tasks.total + reminders.total;
  const done = Number.isFinite(raw.ring.done) ? raw.ring.done : habits.done + tasks.done + reminders.done;
  return {
    date: raw.date || toYmd(new Date()), weekday: raw.weekday ?? new Date().getDay(), isWeekend: !!raw.isWeekend, ownerName: raw.ownerName ?? null, weather: raw.weather ?? null,
    ring: {habits, tasks, reminders, total, done, pct: total > 0 ? (raw.ring.pct ?? Math.round((done / total) * 100)) : null},
    habits: Array.isArray(raw.habits) ? raw.habits.map(habit => ({...habit, week: Array.isArray(habit.week) ? habit.week : [], month: Array.isArray(habit.month) ? habit.month.map(Boolean) : []})) : [],
    milestone: raw.milestone ?? null, goals: Array.isArray(raw.goals) ? raw.goals : [],
    people: {followUps: raw.people?.followUps ?? [], birthdays: raw.people?.birthdays ?? []},
    tips: Array.isArray(raw.tips) ? raw.tips.filter(tip => tip && tip.title).map(tip => ({...tip, actions: Array.isArray(tip.actions) ? tip.actions : []})) : [],
    recap: raw.recap ?? {habitsDone: 0, tasksDone: 0, remindersDone: 0, diaryWritten: false},
    agents: Array.isArray(raw.agents) ? raw.agents : [],
    lastDiary: raw.lastDiary && typeof raw.lastDiary === 'object' && raw.lastDiary.entryId && typeof raw.lastDiary.line === 'string' ? {...raw.lastDiary, title: raw.lastDiary.title ?? '', mood: raw.lastDiary.mood ?? null} : null,
    agentsDone: Array.isArray(raw.agentsDone) ? raw.agentsDone : [],
    peopleSuggested: Array.isArray(raw.peopleSuggested) ? raw.peopleSuggested.filter(person => person && person.id && person.name) : [],
    weekAhead: Array.isArray(raw.weekAhead) ? raw.weekAhead.filter(item => item && item.title) : [],
    money: raw.money && typeof raw.money === 'object' ? {month: Array.isArray(raw.money.month) ? raw.money.month : [], balances: Array.isArray(raw.money.balances) ? raw.money.balances : [], nextPayment: raw.money.nextPayment ?? null} : null,
  };
}

/* ───────────── rings ───────────── */
export const RING_ACCENTS = {habits: '#10B981', tasks: '#3B82F6', reminders: '#F59E0B'} as const;
export type RingSegment = {key: keyof typeof RING_ACCENTS; label: string; fraction: number; radius: number; circumference: number; dashOffset: number; planned: boolean; done: number; total: number};
/** done/total clamped to 0..1; nothing planned → 0. */
export function ringFraction(counts: RingCounts): number {
  if (!counts || counts.total <= 0) return 0;
  return Math.min(1, Math.max(0, counts.done / counts.total));
}
/** Three concentric rings, outer → inner: habits (emerald), tasks (blue), reminders (amber). */
export function ringSegments(ring: Pick<TodayRing, 'habits' | 'tasks' | 'reminders'>, size = 128, stroke = 10, gap = 4): RingSegment[] {
  const defs: {key: RingSegment['key']; label: string; counts: RingCounts}[] = [{key: 'habits', label: 'Привычки', counts: ring.habits}, {key: 'tasks', label: 'Задачи', counts: ring.tasks}, {key: 'reminders', label: 'Напоминания', counts: ring.reminders}];
  return defs.map((def, index) => {
    const radius = size / 2 - stroke / 2 - index * (stroke + gap), circumference = 2 * Math.PI * radius, fraction = ringFraction(def.counts);
    return {key: def.key, label: def.label, fraction, radius, circumference, dashOffset: circumference * (1 - fraction), planned: def.counts.total > 0, done: def.counts.done, total: def.counts.total};
  });
}
/** Centre of the ring: «3 из 5», «2 дела впереди» when nothing is done yet, null when nothing is planned (never «0%»). */
export function ringCentre(ring: Pick<TodayRing, 'done' | 'total' | 'pct'>): {big: string; small: string} | null {
  if (ring.pct === null || ring.total <= 0) return null;
  if (ring.done <= 0) return {big: String(ring.total), small: plural(ring.total, 'дело впереди', 'дела впереди', 'дел впереди')};
  return {big: `${ring.done} из ${ring.total}`, small: ring.done >= ring.total ? 'всё сделано' : 'сделано'};
}

/* ───────────── habits ───────────── */
/** Confetti fires when the habit being checked is the last due-and-undone one. `habits` is the state BEFORE the toggle. */
export function isLastDueHabitJustChecked(habits: Pick<TodayHabit, 'id' | 'dueToday' | 'doneToday'>[], toggledId: string): boolean {
  const toggled = habits.find(habit => habit.id === toggledId);
  if (!toggled || !toggled.dueToday || toggled.doneToday) return false;
  return habits.every(habit => habit.id === toggledId || !habit.dueToday || habit.doneToday);
}
/** Optimistic toggle of one habit inside the overview (ring + recap + streak follow). */
export function applyHabitToggle(overview: TodayOverview, habitId: string): TodayOverview {
  const habit = overview.habits.find(item => item.id === habitId);
  if (!habit) return overview;
  const nowDone = !habit.doneToday, delta = nowDone ? 1 : -1;
  const habits = overview.habits.map(item => item.id !== habitId ? item : {...item, doneToday: nowDone, streak: Math.max(0, item.streak + delta), week: item.week.map((day, index) => index === item.week.length - 1 ? {...day, done: nowDone} : day)});
  const ringHabits = {done: Math.max(0, overview.ring.habits.done + (habit.dueToday ? delta : 0)), total: overview.ring.habits.total};
  const done = Math.max(0, overview.ring.done + (habit.dueToday ? delta : 0));
  return {...overview, habits, ring: {...overview.ring, habits: ringHabits, done, pct: overview.ring.total > 0 ? Math.round((done / overview.ring.total) * 100) : null}, recap: {...overview.recap, habitsDone: Math.max(0, overview.recap.habitsDone + delta)}};
}
export const toggleHabitLog = (habitId: string, date: string) => call('habits.logToggle', {habitId, date}, true);

/* ───────────── labels ───────────── */
export const heroTone = (hour: number): DayPart => dayPart(hour);
const WEEKDAY_SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
export const weekdayShort = (weekday: number) => WEEKDAY_SHORT[((weekday % 7) + 7) % 7] ?? '';
/** «Пятница, 24 октября» */
export function formatDayTitle(date: Date): string {
  const raw = date.toLocaleDateString('ru-RU', {weekday: 'long', day: 'numeric', month: 'long'});
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}
export const formatTime = (ms: number) => new Date(ms).toLocaleTimeString('ru-RU', {hour: '2-digit', minute: '2-digit'});
/** «только что» | «40 с» | «12 мин» | «1 ч 05 мин» */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 10) return 'только что';
  if (seconds < 60) return `${seconds} с`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} мин`;
  return `${Math.floor(minutes / 60)} ч ${String(minutes % 60).padStart(2, '0')} мин`;
}
/** «просрочено на 3 дня» | «сегодня» */
export const followUpLabel = (overdueDays: number) => overdueDays <= 0 ? 'сегодня' : `просрочено на ${overdueDays} ${plural(overdueDays, 'день', 'дня', 'дней')}`;
/** «сегодня» | «завтра» | «через 5 дней» */
export const inDaysLabel = (inDays: number) => inDays <= 0 ? 'сегодня' : inDays === 1 ? 'завтра' : `через ${inDays} ${plural(inDays, 'день', 'дня', 'дней')}`;
/** Goal deadline chip; null without a deadline. */
export function deadlineLabel(daysLeft: number | null): string | null {
  if (daysLeft === null || daysLeft === undefined) return null;
  if (daysLeft < 0) {const over = -daysLeft; return `дедлайн прошёл ${over} ${plural(over, 'день', 'дня', 'дней')} назад`;}
  if (daysLeft === 0) return 'дедлайн сегодня';
  if (daysLeft === 1) return 'дедлайн завтра';
  return `осталось ${daysLeft} ${plural(daysLeft, 'день', 'дня', 'дней')}`;
}
/** «+12°, облачно» (rounded; sign kept for negatives). */
export function weatherLabel(weather: {temperatureC: number; conditions: string | null}): string {
  const t = Math.round(weather.temperatureC), temp = t > 0 ? `+${t}°` : `${t}°`;
  return weather.conditions?.trim() ? `${temp}, ${weather.conditions.trim().toLowerCase()}` : temp;
}
export function providerLabel(provider: string): string {
  const map: Record<string, string> = {claude: 'Claude', 'claude-code': 'Claude', codex: 'Codex', cursor: 'Cursor', kimi: 'Kimi'};
  return map[provider] ?? provider;
}
export const formatNumber = (value: number) => Number.isInteger(value) ? String(value) : value.toLocaleString('ru-RU', {maximumFractionDigits: 1});
/** Agents in flight: ms since `startedAt` (ISO or epoch), 0 when unknown. */
export const agentElapsed = (agent: Pick<TodayAgent, 'startedAt'>, now = Date.now()) => {const start = toMs(agent.startedAt); return start === null ? 0 : Math.max(0, now - start);};

/* ───────────── tips ───────────── */
/** The desktop's labels for the action buttons; the server sends its own, these are the fallback. */
export function tipActionLabel(action: TipAction): string {
  if (action.label?.trim()) return action.label.trim();
  return action.type === 'remind' ? 'Напомнить позже' : action.type === 'goal' ? 'Открыть цель' : 'Сделать';
}
/** «Напомнить позже» → a reminder 3 h from now; returns the HH:MM for the toast «Напомню в HH:MM». */
export async function remindLater(title: string, now = Date.now()): Promise<string> {
  const dueAt = now + 3 * 3600000;
  await call('reminders.create', {title: title.trim().slice(0, 500) || 'Напоминание', dueAt, timeZone: timeZone() ?? null, source: 'user'}, true);
  void resyncNotifications();
  return formatTime(dueAt);
}
/** «Отметить контакт»: an interaction + the follow-up cleared, exactly like the desktop people card. */
export async function logContact(personId: string): Promise<void> {
  await call('people.interactionAdd', {personId, type: 'contact', summary: 'Контакт отмечен на главной', happenedAt: Date.now()}, true);
  await call('people.update', {id: personId, nextFollowUpAt: null}, true);
}

/* ───────────── 2.0.0-beta.15 journal page (mirrors desktop today/today-helpers.ts) ───────────── */
/** `gora-asset://<id>` (server photoUrl) → asset id for `<Avatar photoId>`; a plain id passes through; null otherwise. */
export function assetIdOf(photoUrl: string | null | undefined): string | null {
  if (!photoUrl) return null;
  const match = /^gora-asset:\/\/\/?([^/?#]+)\/?$/i.exec(photoUrl.trim());
  if (match) return match[1];
  return /^[A-Za-z0-9_-]{6,}$/.test(photoUrl.trim()) ? photoUrl.trim() : null;
}
/** «СУББОТА, 24 ОКТЯБРЯ» — the small-caps dateline under the greeting. */
export function dateline(date: Date): string {
  return date.toLocaleDateString('ru-RU', {weekday: 'long', day: 'numeric', month: 'long'}).toUpperCase();
}
/** «+10°» for the dateline tail; sign kept for negatives, nothing for 0. */
export function temperatureLabel(weather: {temperatureC: number} | null | undefined): string | null {
  if (!weather || !Number.isFinite(weather.temperatureC)) return null;
  const t = Math.round(weather.temperatureC);
  return t > 0 ? `+${t}°` : `${t}°`;
}
export type DayProgress = {kind: 'none'} | {kind: 'ahead'; total: number} | {kind: 'partial'; done: number; total: number; fraction: number} | {kind: 'complete'; total: number};
/** The masthead number: nothing planned → nothing; nothing done yet → the count ahead (never «0 из N»); else done of total. */
export function dayProgress(ring: {done: number; total: number}): DayProgress {
  if (ring.total <= 0) return {kind: 'none'};
  if (ring.done <= 0) return {kind: 'ahead', total: ring.total};
  if (ring.done >= ring.total) return {kind: 'complete', total: ring.total};
  return {kind: 'partial', done: ring.done, total: ring.total, fraction: ring.done / ring.total};
}
/** Habits running-head meta: only once something is done («1 из 2», «все отмечены»); null otherwise. */
export function habitsMeta(ring: {done: number; total: number}): string | null {
  if (ring.total <= 0 || ring.done <= 0) return null;
  return ring.done >= ring.total ? 'все отмечены' : `${ring.done} из ${ring.total}`;
}
/** A goal earns a place on the page only when it moved or has a concrete next step. */
export function visibleGoals<T extends {pct: number | null; nextStep: string | null}>(goals: T[]): T[] {
  return goals.filter(goal => (goal.pct !== null && goal.pct > 0) || !!goal.nextStep?.trim());
}
/** Goal deadline as a calm note; overdue is a prompt to update the date, not an alarm; null without a deadline. */
export function deadlineNote(daysLeft: number | null): {text: string; overdue: boolean} | null {
  if (daysLeft === null || daysLeft === undefined) return null;
  if (daysLeft < 0) return {text: 'срок прошёл', overdue: true};
  if (daysLeft === 0) return {text: 'срок сегодня', overdue: false};
  if (daysLeft === 1) return {text: 'срок завтра', overdue: false};
  return {text: `${daysLeft} ${plural(daysLeft, 'день', 'дня', 'дней')} до срока`, overdue: false};
}
/** «ждёт ответа с сегодня» | «ждёт ответа 3 дня» */
export const waitingLabel = (overdueDays: number) => overdueDays <= 0 ? 'ждёт ответа с сегодня' : `ждёт ответа ${overdueDays} ${plural(overdueDays, 'день', 'дня', 'дней')}`;
/** «день рождения сегодня» | «через 5 дней исполнится 30» */
export function birthdayLabel(inDays: number, turns: number | null): string {
  if (turns !== null && turns !== undefined && inDays > 0) return `${inDaysLabel(inDays)} исполнится ${turns}`;
  return turns !== null && turns !== undefined ? `день рождения сегодня, исполняется ${turns}` : `день рождения ${inDaysLabel(inDays)}`;
}
/** The one fact next to a suggested person. */
export function peopleFact(reason: PeopleReason, days: number | null, turns: number | null = null): string {
  switch (reason) {
    case 'followup': return waitingLabel(days ?? 0);
    case 'birthday': return birthdayLabel(days ?? 0, turns);
    default: return days !== null && days > 0 ? `не общались ${days} ${plural(days, 'день', 'дня', 'дней')}` : 'давно не общались';
  }
}
/** Older server (no `peopleSuggested`): the same list built from follow-ups and birthdays, ≤ 3. */
/**
 * 2.0.0-beta.15 (P0): suggestions come ONLY from the server's `peopleSuggested` — it excludes ex/romantic relations,
 * `profile.hideFromHome` and blocked/deceased/«не общаться» tags. Never rebuilt on the phone from followUps/birthdays.
 */
export function suggestPeople(overview: Pick<TodayOverview, 'peopleSuggested'>): TodaySuggestedPerson[] {
  return overview.peopleSuggested.slice(0, 3);
}
/** «Больше не предлагать» / the dossier switch: `people.updateProfile` with `hideFromHome`. */
export const setHideFromHome = (personId: string, hide: boolean) => call('people.updateProfile', {personId, profile: {hideFromHome: hide}}, true);
const DATE_WORD = /^(mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*$|^(понедельник|вторник|среда|четверг|пятница|суббота|воскресенье|января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря|г)$/;
/** An empty or auto-generated date title («Saturday, October 24, 2026», «24 октября 2026», «24.10.2026»): show the time instead. */
export function isDateLikeTitle(title: string | null | undefined): boolean {
  const t = (title ?? '').trim();
  if (!t) return true;
  if (!/(19|20)\d{2}/.test(t)) return false;
  const words = t.toLowerCase().replace(/[\d.,:/-]+/g, ' ').split(/\s+/).filter(Boolean);
  return words.every(word => DATE_WORD.test(word));
}
/** «сегодня, 14:05» | «вчера, 21:10» | «12 окт.» */
export function diaryWhen(at: unknown, now = new Date()): string {
  const ms = toMs(at);
  if (ms === null) return '';
  const date = new Date(ms), dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayStart(now) - dayStart(date)) / 86400000);
  if (days === 0) return `сегодня, ${formatTime(ms)}`;
  if (days === 1) return `вчера, ${formatTime(ms)}`;
  return date.toLocaleDateString('ru-RU', date.getFullYear() === now.getFullYear() ? {day: 'numeric', month: 'short'} : {day: 'numeric', month: 'short', year: 'numeric'}).replace(/ г\.$/, '');
}
/** The quotation is short; long ones are cut at a word with an ellipsis. */
export function clampQuote(line: string, max = 180): string {
  const text = line.trim().replace(/\s+/g, ' ');
  if (text.length <= max) return text;
  const cut = text.slice(0, max), atWord = cut.lastIndexOf(' ');
  return `${(atWord > max * .6 ? cut.slice(0, atWord) : cut).replace(/[,.;:—-]+$/, '')}…`;
}
/** «в работе» | «готово» | «ошибка» | «остановлено» */
export function agentStatusLabel(status: string): string {
  switch (status) {
    case 'running': case 'queued': case 'needs_input': case 'stalled': return 'в работе';
    case 'completed': case 'done': case 'success': return 'готово';
    case 'failed': case 'crashed': case 'error': return 'ошибка';
    default: return 'остановлено';
  }
}
/** Quick-add default: today 20:00 while that is still ≥ 30 min away, else tomorrow 9:00. */
export function quickReminderDefault(now = new Date()): number {
  const evening = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 20, 0, 0, 0);
  if (evening.getTime() - now.getTime() >= 30 * 60000) return evening.getTime();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0).getTime();
}
/** At most one tip on the page, and only the AI one — rule tips duplicate the sections. */
export const aiTip = (tips: Tip[]): Tip | null => tips.find(tip => tip.kind === 'ai' && tip.body?.trim()) ?? null;

/* ───────────── habits month strip ───────────── */
export type MonthCell = {done: boolean; today: boolean};
/** 35 cells oldest → today, padded with «not done» when the server sent fewer. */
export function monthStrip(month: boolean[] | null | undefined, length = 35): MonthCell[] {
  const values = (month ?? []).slice(-length), padded = Array.from({length: Math.max(0, length - values.length)}, () => false).concat(values);
  return padded.map((done, index) => ({done, today: index === length - 1}));
}

/* ───────────── week ahead ───────────── */
export type WeekAheadGroup = {key: string; label: string; items: (WeekAheadItem & {time: string; money: string | null})[]};
/** «Вт, 27 окт» */
export function weekDayLabel(date: Date): string {
  const raw = date.toLocaleDateString('ru-RU', {weekday: 'short', day: 'numeric', month: 'short'}).replace(/\./g, '');
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}
/** Minor units → «1 500 ₽»; an unknown currency falls back to the code. */
export function formatMoney(minor: number, currency: string | null): string {
  const value = minor / 100;
  try {return new Intl.NumberFormat('ru-RU', {style: 'currency', currency: currency || 'RUB', maximumFractionDigits: 0, minimumFractionDigits: 0}).format(value);}
  catch {return `${Math.round(value).toLocaleString('ru-RU')} ${currency ?? ''}`.trim();}
}
/** Items after today grouped by local day in order; each carries its time column and the payment amount. */
export function groupWeekAhead(items: WeekAheadItem[], nowMs: number): WeekAheadGroup[] {
  const todayKey = toYmd(new Date(nowMs));
  const sorted = items.map(item => ({item, ms: toMs(item.at)})).filter((entry): entry is {item: WeekAheadItem; ms: number} => entry.ms !== null && toYmd(new Date(entry.ms)) > todayKey).sort((a, b) => a.ms - b.ms);
  const groups: WeekAheadGroup[] = [];
  for (const {item, ms} of sorted) {
    const date = new Date(ms), key = toYmd(date);
    let group = groups[groups.length - 1];
    if (!group || group.key !== key) {group = {key, label: weekDayLabel(date), items: []}; groups.push(group);}
    const time = item.allDay ? 'весь день' : item.kind === 'payment' && date.getHours() === 0 && date.getMinutes() === 0 ? '' : formatTime(ms);
    group.items.push({...item, time, money: item.kind === 'payment' && item.amount !== null ? formatMoney(item.amount, item.currency) : null});
  }
  return groups;
}

/* ───────────── money ───────────── */
export const monthName = (date: Date) => date.toLocaleDateString('ru-RU', {month: 'long'}).toLowerCase();
/** «октябрь: потрачено 1 500 ₽ · доход 20 000 ₽ · следующий платёж 3 ноя — 12 000 ₽»; zero parts left out; null when nothing to say. */
export function moneyLine(money: TodayMoney | null | undefined, now = new Date()): string | null {
  if (!money) return null;
  const parts: string[] = [];
  const spent = money.month.filter(item => item.spent > 0).map(item => formatMoney(item.spent, item.currency));
  const income = money.month.filter(item => item.income > 0).map(item => formatMoney(item.income, item.currency));
  if (spent.length) parts.push(`потрачено ${spent.join(' + ')}`);
  if (income.length) parts.push(`доход ${income.join(' + ')}`);
  if (money.nextPayment) {
    const ms = toMs(money.nextPayment.date);
    const when = ms === null ? '' : money.nextPayment.daysLeft <= 0 ? 'сегодня' : money.nextPayment.daysLeft === 1 ? 'завтра' : new Date(ms).toLocaleDateString('ru-RU', {day: 'numeric', month: 'short'}).replace(/\./g, '');
    parts.push(`следующий платёж ${when ? `${when} — ` : ''}${formatMoney(money.nextPayment.amount, money.nextPayment.currency)}`);
  }
  if (!parts.length && money.balances?.some(item => item.balance)) return `на счетах ${money.balances.filter(item => item.balance).map(item => formatMoney(item.balance, item.currency)).join(' + ')}`;
  return parts.length ? `${monthName(now)}: ${parts.join(' · ')}` : null;
}

/* ───────────── diary quick entry ───────────── */
/** «24 октября 2026» — the auto title of a quick entry (the page hides date-like titles). */
export const diaryEntryTitle = (date: Date) => date.toLocaleDateString('ru-RU', {day: 'numeric', month: 'long', year: 'numeric'}).replace(/ г\.$/, '');
/** Creates a diary entry in the default space exactly like the desktop quick entry. */
export async function createDiaryEntry(text: string, now = new Date()): Promise<void> {
  const body = text.trim();
  await call('diary.entriesCreate', {title: diaryEntryTitle(now), contentMarkdown: body, content: body, spaceId: 'diary-default'}, true);
}
/** «Москва, Москва» → «Москва» */
export function placeLabel(place: string): string {
  const parts = place.split(',').map(part => part.trim()).filter(Boolean);
  return parts.filter((part, index) => parts.findIndex(other => other.toLowerCase() === part.toLowerCase()) === index).join(', ');
}
