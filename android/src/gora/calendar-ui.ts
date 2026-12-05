import {count, plural} from '../format';

/**
 * D07/D08 (plan 2.0): the words of the calendar. Pure, so the rules are tested: the title of a day in the agenda, the label of a month cell
 * for a screen reader, the muted words under an event («повторяется», «за 15 минут») instead of pills, and the range of the event card.
 */
const DAY = 86400000;
const sod = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
export const dayDelta = (a: Date, b: Date) => Math.round((sod(a).getTime() - sod(b).getTime()) / DAY);
const upper = (text: string) => text.replace(/^./, letter => letter.toUpperCase());

/** «Сегодня, пятница, 20 ноября» / «Завтра» / «Пн, 23 ноября» (the year only when it is not the current one). */
export function agendaDayTitle(date: Date, today: Date): string {
  const diff = dayDelta(date, today), year = date.getFullYear() !== today.getFullYear();
  const long = date.toLocaleDateString('ru-RU', {weekday: 'long', day: 'numeric', month: 'long'}).replace(/ г\.$/, '');
  const short = date.toLocaleDateString('ru-RU', {weekday: 'short', day: 'numeric', month: 'long', ...(year ? {year: 'numeric'} : {})}).replace(/ г\.$/, '').replace(/^([^\s,]+)\.?,/, (_m, day: string) => `${upper(day.replace('.', ''))},`);
  if (diff === 0) return `Сегодня, ${long}`;
  if (diff === 1) return 'Завтра';
  if (diff === -1) return 'Вчера';
  return upper(short).replace(/^([А-Яа-я]+)\.,/, '$1,');
}
/** «20 ноября, 3 события»: the label a screen reader says for a cell of the month. */
export function monthCellLabel(date: Date, events: number): string {
  const day = date.toLocaleDateString('ru-RU', {day: 'numeric', month: 'long'});
  return events ? `${day}, ${count(events, 'событие', 'события', 'событий')}` : day;
}
export const monthTitle = (date: Date) => upper(date.toLocaleDateString('ru-RU', {month: 'long', year: 'numeric'}).replace(/ г\.$/, ''));
/** «за 15 минут», «в момент начала»: lower case for the line under the event. */
export const alertWords = (minutes: number | null): string => {
  if (minutes === null) return '';
  if (minutes === 0) return 'в момент начала';
  if (minutes === 60) return 'за час';
  if (minutes === 120) return 'за 2 часа';
  if (minutes === 1440) return 'за день';
  return `за ${minutes} ${plural(minutes, 'минуту', 'минуты', 'минут')}`;
};
export type EventLike = {kind: 'event' | 'task' | 'reminder'; recurrence: string; alertMinutes: number | null; description?: string};
/** The 12 sp muted words of a row: «Задача доски», «повторяется», «за 15 минут». No pills. */
export function entryWords(entry: EventLike): string[] {
  if (entry.kind === 'task') return ['Задача доски'];
  if (entry.kind === 'reminder') return ['Напоминание', ...(entry.recurrence ? ['повтор'] : [])];
  return [...(entry.recurrence ? ['повторяется'] : []), ...(entry.alertMinutes !== null ? [alertWords(entry.alertMinutes)] : [])];
}
/** Event source: a board task is read on its board, an event of the phone's own calendar is read-only here. */
export type EntrySource = 'event' | 'board' | 'reminder' | 'phone';
export const sourceOf = (wire: {kind?: string; source?: string | null; externalId?: string | null; calendarId?: string | null}): EntrySource =>
  wire.kind === 'boardTask' ? 'board' : wire.kind === 'reminder' ? 'reminder' : wire.source === 'device' || wire.source === 'android' || !!wire.externalId || !!wire.calendarId ? 'phone' : 'event';
/** What the event card offers: «Изменить» first for an editable one; the other kinds have one honest button. */
export function cardButtons(source: EntrySource, canWrite: boolean): string[] {
  if (source === 'board') return ['Открыть доску', 'Закрыть'];
  if (source === 'phone') return ['Открыть в календаре', 'Закрыть'];
  if (source === 'reminder') return canWrite ? ['Изменить', 'Закрыть'] : ['Закрыть'];
  return canWrite ? ['Изменить', 'Дублировать', 'Удалить'] : ['Закрыть'];
}
/** End before start (a range the form refuses, with the line «Конец раньше начала»). */
export const endBeforeStart = (start: number, end: number | null) => end !== null && end <= start;
export const EMPTY_DAY = 'В этот день ничего нет';

/**
 * C-09: the fields of `calendar.eventsUpdate` that the owner really changed (`id` is added by the caller). An unchanged field is not sent,
 * so a multi-day «Весь день» event keeps its range when only the title changes and an event without an end does not get an invented +1 hour.
 * All-day moments are compared by local day (the server may keep midnight in another zone); the last day of an all-day event without an end is its first day.
 */
export type EventSnapshot = {title: string; description: string; start: number; end: number | null; allDay: boolean; alertMinutes: number | null};
export type EventDraftLike = {title: string; description: string; startMs: number; endMs: number | null; allDay: boolean; alertMinutes: number | null; /** undefined: keep the rule */ recurrence?: string | null};
const sameDay = (a: number, b: number) => sod(new Date(a)).getTime() === sod(new Date(b)).getTime();
export function eventPatch(before: EventSnapshot, draft: EventDraftLike): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (draft.title !== before.title) patch.title = draft.title;
  if (draft.description !== before.description) patch.description = draft.description || null;
  const bothAllDay = draft.allDay && before.allDay;
  if (bothAllDay ? !sameDay(draft.startMs, before.start) : draft.startMs !== before.start) patch.startAt = draft.startMs;
  const lastDay = (start: number, end: number | null) => end === null ? sod(new Date(start)).getTime() : sod(new Date(end)).getTime();
  const sameEnd = bothAllDay ? lastDay(draft.startMs, draft.endMs) === lastDay(before.start, before.end) : draft.endMs === before.end;
  if (!sameEnd) patch.endAt = draft.endMs;
  if (draft.allDay !== before.allDay) patch.allDay = draft.allDay;
  if (draft.alertMinutes !== before.alertMinutes) patch.alertMinutes = draft.alertMinutes;
  if (draft.recurrence !== undefined) patch.recurrence = draft.recurrence;
  return patch;
}
/** All-day «Последний день» for the form: the end day of an event, its first day when it has no end. */
export const allDayLastDay = (start: number, end: number | null): number => sod(new Date(end ?? start)).getTime();
/** The `endAt` of an all-day draft: null for a single day, else midnight of the last day. */
export const allDayEnd = (firstDay: number, lastDay: number): number | null => sod(new Date(lastDay)).getTime() <= sod(new Date(firstDay)).getTime() ? null : sod(new Date(lastDay)).getTime();
