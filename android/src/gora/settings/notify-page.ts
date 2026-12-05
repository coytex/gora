import type {CalendarSyncStatus} from '../calendar-sync';
import {pushRow, type PushState} from '../push-native';
import {clock, type QuietHours} from '../waiting-native';
import {plural} from './mcp';

/**
 * The words and rules of «Уведомления и напоминания», its push sheet, «Календарь телефона» and «Внешний вид» (area spec C44–C47).
 * Pure functions: the screens only place the text.
 */
export type Tone = 'muted' | 'warning' | 'danger';
export type Line = {text: string; tone: Tone};

/* ───────────── quiet hours (C44) ───────────── */
export const QUIET_STEP = 5;
const DAY = 24 * 60;
/** A time of the day moved by `delta` minutes around the clock. */
export const shiftMinute = (minute: number, delta: number) => ((Math.round(minute) + delta) % DAY + DAY) % DAY;
/** Hours and minutes of a minute of the day; the minutes snap to the 5-minute grid of the picker. */
export const splitMinute = (minute: number) => {const snapped = Math.round(shiftMinute(minute, 0) / QUIET_STEP) * QUIET_STEP % DAY; return {hour: Math.floor(snapped / 60), minute: snapped % 60};};
export const joinMinute = (hour: number, minute: number) => ((hour % 24 + 24) % 24) * 60 + ((minute % 60) + 60) % 60;
/** The live sentence under the quiet hours; when they are off it says so. */
export const quietNote = (quiet: QuietHours) => quiet.enabled ? `Тихо с ${clock(quiet.startMinute)} до ${clock(quiet.endMinute)}. Всё остаётся в разделе «Что ждёт вас».` : 'Уведомления приходят в любое время.';

/* ───────────── «Сейчас» (C44) ───────────── */
export type PhoneNotify = {notify: boolean; exact: boolean};
export const notifyValue = (phone: PhoneNotify | null) => !phone ? '…' : phone.notify ? 'Вкл' : 'Выкл';
export const notifyLine = (phone: PhoneNotify | null) => phone && !phone.notify ? 'Выключены в Android' : undefined;
export const exactValue = (phone: PhoneNotify | null) => !phone ? '…' : phone.exact ? 'Вкл' : 'Нужно разрешение';
export const TEST_LINE = 'Придёт через 10 секунд';

/** The value of «Когда Gora закрыта»: through which app, or what is wrong. */
export function pushValue(state: PushState | null): Line {
  if (!state) return {text: '…', tone: 'muted'};
  if (!state.distributor) return {text: 'Не настроено', tone: 'muted'};
  if (state.failure) return {text: 'Не работает', tone: 'warning'};
  return {text: state.endpoint ? `Через ${state.distributor}` : 'Подключаем…', tone: 'muted'};
}

/* ───────────── the sheet of the push channel (C45) ───────────── */
export type PushSheetView = {dot: 'ok' | 'wait' | 'bad' | 'none'; value: string; note: string; choose: string | null; install: boolean; disable: boolean};
/**
 * The state of the sheet. `fresh`: the owner chose an app a moment ago, so the address that has not reached the server yet is
 * «Подключаем», not a failure; `offline`: the server cannot be reached, so it will learn the address later.
 */
export function pushSheet(state: PushState, {offline = false, fresh = false}: {offline?: boolean; fresh?: boolean} = {}): PushSheetView {
  const row = pushRow(state);
  if (!state.distributor) return {dot: 'none', value: row.value, note: row.note, choose: state.installed > 0 ? 'Выбрать приложение' : null, install: state.installed === 0, disable: false};
  if (state.failure) return {dot: 'bad', value: row.value, note: row.note, choose: 'Сменить', install: false, disable: true};
  if (!state.endpoint) return {dot: 'wait', value: row.value, note: row.note, choose: 'Сменить', install: false, disable: true};
  if (!state.server) {
    if (offline) return {dot: 'wait', value: `Работает через ${state.distributor}`, note: 'Сервер узнает адрес, когда появится связь.', choose: 'Сменить', install: false, disable: true};
    if (fresh) return {dot: 'wait', value: `Подключаем: ${state.distributor}`, note: 'Сообщаем адрес серверу.', choose: 'Сменить', install: false, disable: true};
    return {dot: 'bad', value: 'Не работает', note: 'Сервер не получил адрес. Выберите приложение ещё раз или проверьте связь.', choose: 'Сменить', install: false, disable: true};
  }
  return {dot: 'ok', value: row.value, note: row.note, choose: 'Сменить', install: false, disable: true};
}
export const NTFY_LINKS = {play: 'market://details?id=io.heckel.ntfy', web: 'https://f-droid.org/packages/io.heckel.ntfy/'};

/* ───────────── the phone's calendar (C47) ───────────── */
export const events = (n: number) => `${n} ${plural(n, 'событие', 'события', 'событий')}`;
export const CALENDAR = {
  title: 'Синхронизировать напоминания с календарём',
  offLine: 'Напоминания Gora появятся событиями в календаре телефона, в обе стороны',
  note: 'Уведомления присылает только Gora, с кнопками «Готово» и «Отложить», поэтому события в календаре телефона создаются без собственных напоминаний.',
  picker: 'Календарь для напоминаний', create: 'Создать календарь «Gora» на телефоне',
  offTitle: 'Выключить синхронизацию', keep: 'Оставить события в календаре', remove: 'Удалить события Gora',
  offDetail: 'Напоминания Gora и события в календаре перестанут обновляться друг из друга.',
  blockedTitle: 'Нет доступа к календарю', blockedText: 'Разрешите Gora доступ к календарю в настройках Android.',
  noAccess: 'Нет доступа к календарю', noAccessAction: 'Открыть настройки Android',
} as const;
/** «Календарь «Gora» · 34 события» for the row of C44; «Выкл» when it is off. */
export function calendarValue(status: CalendarSyncStatus | null): string {
  if (!status) return '…';
  if (!status.enabled) return 'Выкл';
  return `Календарь «${status.calendarName ?? 'Gora'}» · ${events(status.mapped)}`;
}
/** The line under the switch of C47 by the state; `ago` turns a time into «5 мин назад». */
export function calendarLine(status: CalendarSyncStatus | null, busy: string | null, ago: (time: number) => string): {text: string; tone: Tone} {
  if (busy) return {text: busy, tone: 'muted'};
  if (!status || !status.enabled) return {text: CALENDAR.offLine, tone: 'muted'};
  if (!status.permission) return {text: CALENDAR.noAccess, tone: 'warning'};
  const parts = [`Календарь «${status.calendarName ?? 'Gora'}»`, events(status.mapped), status.lastSync ? `синхр. ${ago(status.lastSync)}` : 'ещё не синхронизировано'];
  return {text: parts.join(' · '), tone: 'muted'};
}
const two = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['янв.', 'февр.', 'мар.', 'апр.', 'мая', 'июн.', 'июл.', 'авг.', 'сент.', 'окт.', 'нояб.', 'дек.'];
const dayOf = (ms: number) => {const date = new Date(ms); date.setHours(0, 0, 0, 0); return date.getTime();};
/** «сегодня 09:00», «вчера 18:30», «12 нояб. 09:00». */
function dayAndTime(time: number, now: number): string {
  const date = new Date(time), clock = `${two(date.getHours())}:${two(date.getMinutes())}`, days = Math.round((dayOf(time) - dayOf(now)) / 86_400_000);
  return days === 0 ? `сегодня ${clock}` : days === -1 ? `вчера ${clock}` : `${date.getDate()} ${MONTHS[date.getMonth()]} ${clock}`;
}
/** «только что», «5 мин назад», then the day and the time («вчера 18:30»). */
export function agoText(time: number, now = Date.now()): string {
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1) return 'только что';
  if (minutes < 60) return `${minutes} мин назад`;
  return dayAndTime(time, now);
}
export const pendingLine = (n: number) => `Ждут отправки в Gora: ${n}`;

/* ───────────── «Внешний вид» (C46) ───────────── */
const plural2 = (n: number) => plural(n, 'виджет', 'виджета', 'виджетов');
/** «На экране 2 виджета» or the invitation to add one. */
export const widgetsLine = (count: number | null) => count === null ? undefined : count > 0 ? `На экране ${count} ${plural2(count)}` : 'Добавьте виджет Gora на главный экран';
export const WIDGETS_NOTE = 'Выключено: пока Gora заблокирована, виджеты показывают «Скрыто, откройте Gora».';
export const LOCALE_NOTE = 'Язык ошибок и уведомлений, которые присылает сервер. Само приложение на телефоне пока на русском.';
