import {call} from '../native';
import {toMs} from '../screens/life/shared';
import {notifications} from './device';
import {calendarSync} from './calendar-sync';
import {fm, type FileEntry, type Root} from './files';

/**
 * 2.0.0-beta.5 «Главная» и «Напоминания»: typed tRPC helpers over reminders.*, habits.*, people.followUpsDue and
 * calendar.entriesList. Server dates arrive as ISO strings (superjson Date) or epoch ms; everything here is normalised to
 * epoch ms with `toMs`, like CalendarScreen does.
 */

/* ───────────── reminders ───────────── */
export type ReminderSource = 'user' | 'agent' | 'device';
export type ReminderStatus = 'open' | 'done';
/** reminders.* row as it arrives (dates unknown shape). */
export type ReminderWire = {id: string; title: string; notes?: string | null; dueAt: unknown; timeZone?: string | null; rrule?: string | null; status: string; completedAt?: unknown; snoozedUntil?: unknown;
  occurrence?: number; personId?: string | null; projectId?: string | null; chatId?: string | null; source?: string; createdAt?: unknown; updatedAt?: unknown};
export type Reminder = {id: string; title: string; notes: string; dueAt: number; /** when it actually fires: the snooze time when snoozed past dueAt */ at: number; snoozedUntil: number | null; timeZone: string | null; rrule: string | null;
  status: ReminderStatus; completedAt: number | null; source: ReminderSource; personId: string | null; projectId: string | null; chatId: string | null};

export function toReminder(wire: ReminderWire): Reminder {
  const dueAt = toMs(wire.dueAt) ?? Date.now(), snoozed = toMs(wire.snoozedUntil);
  const source = wire.source === 'agent' || wire.source === 'device' ? wire.source : 'user';
  return {id: wire.id, title: wire.title || 'Без названия', notes: wire.notes || '', dueAt, at: snoozed !== null && snoozed > dueAt ? snoozed : dueAt, snoozedUntil: snoozed, timeZone: wire.timeZone ?? null, rrule: wire.rrule || null,
    status: wire.status === 'done' ? 'done' : 'open', completedAt: toMs(wire.completedAt), source, personId: wire.personId ?? null, projectId: wire.projectId ?? null, chatId: wire.chatId ?? null};
}
export const byAt = (a: Reminder, b: Reminder) => a.at - b.at || a.title.localeCompare(b.title, 'ru');

export type Recurrence = 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'yearly';
export const RECURRENCES: {id: Recurrence; label: string}[] = [
  {id: 'none', label: 'Не повторять'}, {id: 'daily', label: 'Каждый день'}, {id: 'weekdays', label: 'По будням'}, {id: 'weekly', label: 'Каждую неделю'}, {id: 'monthly', label: 'Каждый месяц'}, {id: 'yearly', label: 'Каждый год'},
];
/** RRULE → one of the shorthand choices, `none` for no rule, `null` for a rule the phone can't express (kept as is). */
export function recurrenceOf(rrule: string | null | undefined): Recurrence | null {
  if (!rrule) return 'none';
  if (RECURRENCES.some(item => item.id === rrule)) return rrule as Recurrence;
  const rule = rrule.replace(/^RRULE:/i, '').toUpperCase();
  const field = (name: string) => new RegExp(`(?:^|;)${name}=([^;]+)`).exec(rule)?.[1];
  if (/COUNT=|UNTIL=/.test(rule) || (field('INTERVAL') && field('INTERVAL') !== '1')) return null;
  const freq = field('FREQ'), days = field('BYDAY');
  if (freq === 'DAILY' && !days) return 'daily';
  if (freq === 'WEEKLY' && days && days.split(',').sort().join() === 'FR,MO,TH,TU,WE') return 'weekdays';
  if (freq === 'WEEKLY' && (!days || !days.includes(','))) return 'weekly';
  if (freq === 'MONTHLY' && !days) return 'monthly';
  if (freq === 'YEARLY' && !days && !field('BYMONTH') && !field('BYMONTHDAY')) return 'yearly';
  return null;
}
const RULE_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'], SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** «MO»…«SU»: the weekday of a moment in the reminder's own time zone (the device's when the reminder has none). */
export function weekdayCode(ms: number, timeZone?: string | null): string {
  try {
    const name = new Intl.DateTimeFormat('en-US', {weekday: 'short', ...(timeZone ? {timeZone} : {})}).format(new Date(ms)), index = SHORT_DAYS.indexOf(name);
    if (index >= 0) return RULE_DAYS[index]!;
  } catch {/* unknown zone: the device's weekday */}
  return RULE_DAYS[new Date(ms).getDay()]!;
}
/**
 * D-14: a weekly reminder remembers its weekday in the rule (`BYDAY=MO`), so moving it to another day without touching the rule keeps firing
 * on the old weekday. This is the `recurrence` to send together with the new due time: `weekly` (the server rebuilds the weekday from the new
 * time) or, for a custom single-day rule (every 2 weeks, a count, an end date), the same rule with the new weekday. `undefined` leaves the rule
 * alone (no rule, other frequency, several days, or the weekday did not change).
 */
export function recurrenceAfterMove(rrule: string | null | undefined, oldDueMs: number, newDueMs: number, timeZone?: string | null): string | undefined {
  if (!rrule || weekdayCode(oldDueMs, timeZone) === weekdayCode(newDueMs, timeZone)) return undefined;
  if (recurrenceOf(rrule) === 'weekly') return 'weekly';
  const rule = rrule.replace(/^RRULE:/i, '');
  if (!/(?:^|;)FREQ=WEEKLY(?:;|$)/i.test(rule)) return undefined;
  const days = /(?:^|;)BYDAY=([^;]+)/i.exec(rule)?.[1];
  if (!days || days.includes(',')) return undefined;
  return rule.replace(/(^|;)BYDAY=[^;]+/i, `$1BYDAY=${weekdayCode(newDueMs, timeZone)}`);
}
/** Short label for the list: «Каждый день»; unusual rules degrade to «Повторяется». */
export function recurrenceLabel(rrule: string | null | undefined): string {
  if (!rrule) return '';
  const known = recurrenceOf(rrule);
  if (known && known !== 'none') return RECURRENCES.find(item => item.id === known)!.label;
  if (/FREQ=YEARLY/i.test(rrule) && !/INTERVAL=(?!1(?:;|$))/i.test(rrule)) return 'Каждый год';
  return 'Повторяется';
}

const sod = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const clock = (ms: number) => new Date(ms).toLocaleTimeString('ru-RU', {hour: '2-digit', minute: '2-digit'});
const WEEKDAY = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
/** «сегодня 09:00», «завтра 09:00», «вчера 18:30», «пн 09:00» (this week), «12 нояб. 09:00». */
export function whenLabel(ms: number, now = Date.now()): string {
  const diff = Math.round((sod(new Date(ms)).getTime() - sod(new Date(now)).getTime()) / 86400000);
  if (diff === 0) return `сегодня ${clock(ms)}`;
  if (diff === 1) return `завтра ${clock(ms)}`;
  if (diff === -1) return `вчера ${clock(ms)}`;
  if (diff > 1 && diff < 7) return `${WEEKDAY[new Date(ms).getDay()]} ${clock(ms)}`;
  const date = new Date(ms), year = date.getFullYear() !== new Date(now).getFullYear();
  return `${date.toLocaleDateString('ru-RU', year ? {day: 'numeric', month: 'short', year: 'numeric'} : {day: 'numeric', month: 'short'}).replace(/ г\.$/, '')} ${clock(ms)}`;
}
export const timeZone = () => {try {return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;} catch {return undefined;}};

export type ReminderDraft = {title: string; notes?: string | null; dueAt: number; recurrence?: Recurrence; personId?: string | null; projectId?: string | null; chatId?: string | null};
export const reminders = {
  /** All open reminders (`reminders.list {}`); `includeDone` adds finished ones. */
  listInput: (includeDone = false) => (includeDone ? {includeDone: true} : {}),
  create: async (draft: ReminderDraft) => toReminder(await call<ReminderWire>('reminders.create', {...draft, timeZone: timeZone() ?? null, source: 'device'}, true)),
  update: async (id: string, patch: Partial<ReminderDraft>) => toReminder(await call<ReminderWire>('reminders.update', {id, ...patch}, true)),
  /** A recurring reminder comes back moved to its next occurrence (status stays «open»). */
  complete: async (id: string) => toReminder(await call<ReminderWire>('reminders.complete', {id}, true)),
  reopen: async (id: string) => toReminder(await call<ReminderWire>('reminders.reopen', {id}, true)),
  snooze: async (id: string, until: number) => toReminder(await call<ReminderWire>('reminders.snooze', {id, until}, true)),
  remove: (id: string) => call<{deleted: boolean}>('reminders.delete', {id}, true),
};

/** Home-screen widgets (src/gora/widgets.ts) re-publish after every reminders resync, including the assistant's LIFE_TOOL path. */
const resyncHooks = new Set<() => void>();
export function onNotificationsResynced(hook: () => void): () => void {resyncHooks.add(hook); return () => {resyncHooks.delete(hook);};}
/**
 * Re-feeds the phone's local notifications from `reminders.upcoming` (−10 min … +48 h). Call after every reminder change,
 * on app start and on resume. Never throws: a failed resync is retried by the next trigger.
 */
let resyncing: Promise<void> | null = null, again = false;
// Reminders moved/finished from the phone's calendar app: reschedule the local notifications too.
calendarSync.onApplied(() => void resyncNotifications());
export function resyncNotifications(): Promise<void> {
  if (resyncing) {again = true; return resyncing;}
  resyncing = (async () => {
    do {
      again = false;
      try {
        const now = Date.now();
        const feed = await call<unknown[]>('reminders.upcoming', {from: now - 10 * 60000, to: now + 48 * 3600000});
        await notifications.schedule(Array.isArray(feed) ? feed : []);
        // «Синхронизировать напоминания с телефоном»: the same triggers mirror reminders into the phone calendar (no-op when off).
        calendarSync.request();
      } catch {/* offline / module missing: the next trigger retries */}
    } while (again);
  })().finally(() => {resyncing = null; resyncHooks.forEach(hook => {try {hook();} catch {/* ignore */}});});
  return resyncing;
}

/* ───────────── habits ───────────── */
/** habits.dueToday row: only habits not yet completed today. `today` is the server's local YYYY-MM-DD. */
export type DueHabit = {id: string; name: string; color: string | null; today: string};
export const toggleHabit = (habit: Pick<DueHabit, 'id' | 'today'>) => call('habits.logToggle', {habitId: habit.id, date: habit.today}, true);
/** Server colours are free strings; React Native throws on unknown ones. */
export const safeColor = (value: string | null | undefined): string | null => value && /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\([^)]*\))$/i.test(value.trim()) ? value.trim() : null;

/* ───────────── people ───────────── */
export type FollowUp = {id: string; name: string; relationship?: string; nextFollowUpAt?: unknown; lastContactAt?: unknown};

/* ───────────── calendar / boards for «today» ───────────── */
export type CalendarWire = {kind?: string; id?: string; sourceId?: string; boardId?: string; title?: string; startAt?: unknown; endAt?: unknown; dueDate?: unknown; allDay?: number | boolean | null; completed?: unknown};
export type DayAgenda = {events: {key: string; title: string; start: number; allDay: boolean}[]; cards: {key: string; boardId: string; title: string; due: number; overdue: boolean}[]};
/**
 * Splits calendar.entriesList (events + board cards assigned to me with a due date) into today's events and my cards
 * that are due today or overdue. There is no «assigned to me without a due date» endpoint on the server.
 */
export function dayAgenda(wire: CalendarWire[] | null, today: Date): DayAgenda {
  const from = sod(today).getTime(), to = from + 86400000;
  const events: DayAgenda['events'] = [], cards: DayAgenda['cards'] = [];
  for (const item of wire || []) {
    const start = toMs(item.startAt) ?? toMs(item.dueDate);
    if (start === null) continue;
    if (item.kind === 'boardTask') {
      if (item.completed === 1 || item.completed === true || start >= to) continue;
      cards.push({key: `card:${item.sourceId ?? item.id}`, boardId: item.boardId ?? '', title: (item.title || '').trim() || 'Без названия', due: start, overdue: start < from});
    } else if (start >= from && start < to) {
      events.push({key: `event:${item.sourceId ?? item.id}`, title: (item.title || '').trim() || 'Без названия', start, allDay: item.allDay === 1 || item.allDay === true});
    }
  }
  events.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start);
  cards.sort((a, b) => a.due - b.due);
  return {events, cards};
}
export const AGENDA_BACK_DAYS = 30;

/* ───────────── quick note ───────────── */
/** A new empty note in the library root (same as «Новая заметка» in Файлах). */
export async function createQuickNote(): Promise<FileEntry> {
  const roots = await call<Root[]>('fileManager.roots', {});
  const root = (roots || []).find(item => item.id === 'library') ?? (roots || [])[0];
  if (!root) throw new Error('Нет доступных папок для заметки');
  return fm.createNote(root.id);
}

/* ───────────── D05/D06 (plan 2.0): sections, subtitle, quick times ───────────── */
export type ReminderSectionKey = 'overdue' | 'today' | 'later';
/** «Просрочено», «Сегодня», «Позже»; an empty section is not shown. */
export const REMINDER_SECTION_TITLE: Record<ReminderSectionKey, string> = {overdue: 'Просрочено', today: 'Сегодня', later: 'Позже'};
export function reminderSections(open: Reminder[], now = Date.now()): {key: ReminderSectionKey; title: string; items: Reminder[]}[] {
  const tomorrow = sod(new Date(now)).getTime() + 86400000;
  const out: {key: ReminderSectionKey; title: string; items: Reminder[]}[] = (['overdue', 'today', 'later'] as const).map(key => ({key, title: REMINDER_SECTION_TITLE[key], items: []}));
  for (const item of [...open].sort(byAt)) out[item.at < now ? 0 : item.at < tomorrow ? 1 : 2]!.items.push(item);
  return out.filter(section => section.items.length);
}
/** «Сегодня: 2 · просрочено 1»; nothing to say means no subtitle. */
export function reminderSubtitle(open: Reminder[], now = Date.now()): string {
  const sections = reminderSections(open, now), today = sections.find(item => item.key === 'today')?.items.length ?? 0, overdue = sections.find(item => item.key === 'overdue')?.items.length ?? 0;
  return [today ? `Сегодня: ${today}` : '', overdue ? `просрочено ${overdue}` : ''].filter(Boolean).join(' · ');
}
/** The second line of a row: «Сегодня, 18:00 · повтор: каждую неделю · отложено до 19:00». */
export function reminderLine(item: Reminder, now = Date.now()): string {
  const repeat = recurrenceLabel(item.rrule), snoozed = item.snoozedUntil !== null && item.snoozedUntil > item.dueAt && item.snoozedUntil > now;
  const when = whenLabel(item.dueAt, now).replace(/^./, letter => letter.toUpperCase()).replace(/^(Сегодня|Завтра|Вчера) /, '$1, ');
  return [when, repeat ? `повтор: ${repeat.charAt(0).toLowerCase()}${repeat.slice(1)}` : '', snoozed ? `отложено до ${clock(item.snoozedUntil as number)}` : ''].filter(Boolean).join(' · ');
}
/** D06 quick times in one constant: «Через час», «Сегодня в 19:00» (hidden after 19:00), «Завтра в 09:00». */
export const QUICK_TIMES = [
  {id: 'hour', label: 'Через час', at: (now: Date) => {const next = new Date(now); next.setMinutes(Math.ceil(next.getMinutes() / 5) * 5, 0, 0); next.setHours(next.getHours() + 1); return next.getTime();}, visible: () => true},
  {id: 'evening', label: 'Сегодня в 19:00', at: (now: Date) => new Date(now.getFullYear(), now.getMonth(), now.getDate(), 19).getTime(), visible: (now: Date) => now.getHours() < 19},
  {id: 'morning', label: 'Завтра в 09:00', at: (now: Date) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9).getTime(), visible: () => true},
] as const;
export const quickTimes = (now = new Date()) => QUICK_TIMES.filter(item => item.visible(now)).map(item => ({id: item.id, label: item.label, ms: item.at(now)}));
/** D05 «Отложить»: the three presets (the fourth, «Выбрать время…», opens the date-time sheet). */
export function snoozePresets(now = new Date()): {id: string; label: string; ms: number; text: string}[] {
  return [
    {id: '10m', label: 'На 10 минут', ms: now.getTime() + 600000, text: 'на 10 минут'}, {id: '1h', label: 'На 1 час', ms: now.getTime() + 3600000, text: 'на 1 час'},
    {id: 'tomorrow', label: 'До завтра 09:00', ms: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9).getTime(), text: 'до завтра 09:00'},
  ];
}
/** The toast after «Готово»: a repeating reminder says where it moved. */
export function completedText(before: Reminder, after: Reminder | null): string {
  if (!before.rrule || !after || after.status !== 'open') return 'Готово';
  const date = new Date(after.at), year = date.getFullYear() !== new Date().getFullYear();
  return `Готово — следующий раз перенесён на ${date.toLocaleDateString('ru-RU', year ? {day: 'numeric', month: 'short', year: 'numeric'} : {day: 'numeric', month: 'short'}).replace(/ г\.$/, '').replace('.', '')}`;
}
