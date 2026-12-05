import {shortDate} from '../format';
import {normalizeResult} from './analytics';
import {dateLine} from './home';
import {dayAgenda, toReminder, whenLabel, type CalendarWire, type DayAgenda, type Reminder, type ReminderWire} from './life';
import {clampQuote, dayProgress, formatTime, weatherLabel, type TodayHabit, type TodayOverview} from './today';
import {moodLine, plural} from './today-mood';
import type {ModuleId} from './modules';

/**
 * Главная: «Сводка» and «На сегодня». Pure helpers, the hook that feeds them is `src/screens/home/useHomeToday.ts`. Every part of the day
 * is optional: a server without `diary.todayOverview`, `calendar.entriesList`, `reminders.list` or `analytics.day` simply leaves its part out.
 */
export const TODAY_SHOWN = 4;
export const TODAY_SCOPE = 'home-today';
const HOUR = 3600000, DAY = 86400000;

export type TodayKind = 'event' | 'card' | 'reminder' | 'habit';
export type TodayItem = {
  key: string; kind: TodayKind; title: string;
  /** «Событие», «Напоминание», «Просрочено · вчера 22:00», «Привычка · серия 12»: the kind in words, never only a glyph. */
  line: string; /** the clock time on the right, when the item has one */ value?: string;
  /** when it starts or is due (an all-day item: the day) */ at: number; allDay: boolean; overdue: boolean; done: boolean; habitId?: string;
};

const startOfDay = (ms: number) => {const date = new Date(ms); return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();};

/**
 * Today's calendar events and board cards, reminders due today (and overdue) and the habits due today as one list: all-day items first, then by
 * time (overdue ones are earliest), habits last with the undone ones before the done ones. An event stays for an hour after it starts.
 */
export function buildTodayItems({agenda, reminders, habits, now}: {agenda: DayAgenda | null; reminders: Reminder[]; habits: Pick<TodayHabit, 'id' | 'name' | 'dueToday' | 'doneToday' | 'streak'>[]; now: number}): TodayItem[] {
  const end = startOfDay(now) + DAY, items: TodayItem[] = [];
  for (const event of agenda?.events ?? []) {
    if (!event.allDay && event.start + HOUR <= now) continue;
    items.push({key: event.key, kind: 'event', title: event.title, line: 'Событие', value: event.allDay ? 'весь день' : formatTime(event.start), at: event.start, allDay: event.allDay, overdue: false, done: false});
  }
  for (const card of agenda?.cards ?? []) {
    items.push({key: card.key, kind: 'card', title: card.title, line: card.overdue ? `Доска · просрочено ${shortDate(card.due)}` : 'Доска · срок сегодня', at: card.due, allDay: true, overdue: card.overdue, done: false});
  }
  for (const reminder of reminders) {
    if (reminder.status !== 'open' || reminder.at >= end) continue;
    const overdue = reminder.at < now;
    items.push({key: `reminder:${reminder.id}`, kind: 'reminder', title: reminder.title, line: overdue ? `Просрочено · ${whenLabel(reminder.at, now)}` : 'Напоминание', value: overdue ? undefined : formatTime(reminder.at), at: reminder.at, allDay: false, overdue, done: false});
  }
  const rank = (item: TodayItem) => item.kind === 'habit' ? 2 : item.allDay ? 0 : 1;
  items.sort((a, b) => rank(a) - rank(b) || a.at - b.at || a.title.localeCompare(b.title, 'ru'));
  const due = habits.filter(habit => habit.dueToday).map<TodayItem>(habit => ({key: `habit:${habit.id}`, kind: 'habit', title: habit.name, line: habit.streak > 0 ? `Привычка · серия ${habit.streak}` : 'Привычка', at: 0, allDay: false, overdue: false, done: habit.doneToday, habitId: habit.id}));
  return [...items, ...due.filter(item => !item.done), ...due.filter(item => item.done)];
}

/** The rows to draw: up to `shown`, and how many are left for «Все N». */
export function visibleToday<T>(items: T[], shown = TODAY_SHOWN): {rows: T[]; more: number} {
  return {rows: items.slice(0, shown), more: Math.max(0, items.length - shown)};
}

/**
 * The agenda of the day. Events belong to the calendar module and board cards to boards: the rows of a module that is off are left out
 * (`moduleOn`: all on by default).
 */
export const agendaOf = (wire: CalendarWire[] | null | undefined, startMs: number, moduleOn: (id: ModuleId) => boolean = () => true): DayAgenda | null =>
  wire ? dayAgenda(wire.filter(item => item.kind === 'boardTask' ? moduleOn('boards') : moduleOn('calendar')), new Date(startMs)) : null;

/**
 * The day's overview without the parts of modules that are off: habits, goals, milestone and the habit share of the ring (growth), follow-ups,
 * birthdays and suggested people (people), the money line (finance), the last diary page (spaces). The server still sends them; the phone hides them.
 */
export function scopeOverview(overview: TodayOverview | null, moduleOn: (id: ModuleId) => boolean): TodayOverview | null {
  if (!overview) return overview;
  let next = overview;
  if (!moduleOn('growth')) {
    const ring = {...next.ring, habits: {done: 0, total: 0}};
    ring.total = Math.max(0, next.ring.total - next.ring.habits.total); ring.done = Math.max(0, next.ring.done - next.ring.habits.done);
    ring.pct = ring.total > 0 ? Math.round((ring.done / ring.total) * 100) : null;
    next = {...next, habits: [], goals: [], milestone: null, ring};
  }
  if (!moduleOn('people')) next = {...next, people: {followUps: [], birthdays: []}, peopleSuggested: []};
  if (!moduleOn('finance')) next = {...next, money: null};
  if (!moduleOn('spaces')) next = {...next, lastDiary: null, recap: {...next.recap, diaryWritten: false}};
  return next;
}
export const remindersOf = (wire: ReminderWire[] | null | undefined): Reminder[] => (wire ?? []).map(toReminder);

export type SummaryLines = {mood: string | null; progress: string | null};
const ALL_DONE = 'Всё на сегодня сделано';
/**
 * The summary under the greeting: the one fact of the moment (`moodLine`, from the overview and the calendar) and the quiet progress of the
 * day's ring («Сделано 3 из 8»). Without the overview the mood still comes from the calendar, and the progress is left out.
 */
export function summaryLines({overview, agenda, itemCount, now}: {overview: TodayOverview | null; agenda: DayAgenda | null; itemCount: number; now: number}): SummaryLines {
  const events = agenda?.events ?? [], left = events.filter(event => event.allDay || event.start + HOUR > now);
  const next = events.find(event => !event.allDay && event.start > now);
  const ring = overview?.ring ?? {done: 0, total: 0, habits: {done: 0, total: 0}};
  let mood = moodLine({hour: new Date(now).getHours(), isWeekend: !!overview?.isWeekend, ring, eventsLeft: left.length, nextEventTime: next ? formatTime(next.start) : null,
    followUps: overview?.people.followUps.length ?? 0, followUpName: overview?.people.followUps[0]?.name ?? null, birthdayToday: overview?.people.birthdays.find(item => item.inDays === 0)?.name ?? null, topGoal: overview?.goals[0]?.title ?? null, milestone: overview?.milestone ?? null});
  const state = overview ? dayProgress(ring) : {kind: 'none' as const};
  const progress = state.kind === 'ahead' ? `Впереди ${state.total} ${plural(state.total, 'дело', 'дела', 'дел')}`
    : state.kind === 'partial' ? `Сделано ${state.done} из ${state.total}`
    : state.kind === 'complete' && mood !== ALL_DONE ? `Сделано ${state.total} из ${state.total}` : null;
  if (!mood && !progress && itemCount > 0) mood = `На сегодня ${itemCount} ${plural(itemCount, 'дело', 'дела', 'дел')}`;
  return {mood, progress};
}

export type YesterdayLine = {kind: 'ready'; text: string} | {kind: 'make'} | null;
/** The first sentence of a text, cut at a word when it is long. */
export function firstSentence(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return clampQuote(/^[\s\S]*?[.!?…](?=\s|$)/.exec(flat)?.[0] ?? flat, max);
}
/** «Вчера: …» from `analytics.day`: ready → its first sentence, not collected yet → a quiet link to collect, anything else (empty, error, no procedure) → nothing. */
export function yesterdayLine(raw: unknown, date: string): YesterdayLine {
  if (!raw) return null;
  const result = normalizeResult(raw, date);
  if (result.status === 'missing') return {kind: 'make'};
  if (result.status !== 'ready') return null;
  const text = firstSentence(result.analytics.summary);
  return text ? {kind: 'ready', text} : null;
}

/** «Четверг, 20 ноября · +3°, облачно»: the weather joins the date when the overview has it. */
export function dateWithWeather(now: Date, weather: TodayOverview['weather'] | undefined): string {
  return weather && Number.isFinite(weather.temperatureC) ? `${dateLine(now)} · ${weatherLabel(weather)}` : dateLine(now);
}
