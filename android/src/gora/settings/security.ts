import type {LockedStatus} from '../locked';
import {clockText, type MacStatus} from '../mac';

/**
 * «Безопасность и доступ ИИ» (C49): the line of «Доступ ИИ к Mac» and the state of «Ассистент без разблокировки». The switch is the one
 * native setting that already exists (the wake-word `onlyUnlocked`, inverted): turning it off makes the native layer revoke the key on
 * the server (or remember to, when there is no link) and erase it here; turning it on provisions it at the next unlocked connection.
 */
export const LOCKED_ROW = {title: 'Ассистент без разблокировки', line: 'Звонки, будильники, таймеры, напоминания, заметки, расписание'} as const;
export const LOCKED_WORKS = 'Работает';
export const LOCKED_WAITS = 'Ключ обновится при следующем входе';
export const LOCKED_REVOKE_LATER = 'Отзовём на сервере при подключении';
export const LOCKED_UNSUPPORTED = 'Этот сервер не умеет: обновите Gora на сервере';

/** The switch is on when the setting is on (not `onlyUnlocked`); the state under it comes from what the native layer holds. */
export function lockedState(input: {status: LockedStatus | null; onlyUnlocked: boolean | null; offline: boolean}): {on: boolean; state: string | null; known: boolean} {
  if (input.onlyUnlocked === null) return {on: false, state: null, known: false};
  const on = !input.onlyUnlocked, status = input.status;
  if (!on) return {on, state: input.offline ? LOCKED_REVOKE_LATER : null, known: true};
  if (status?.supported === false) return {on, state: LOCKED_UNSUPPORTED, known: true};
  if (status && status.provisioned && !status.stale) return {on, state: LOCKED_WORKS, known: true};
  return {on, state: LOCKED_WAITS, known: true};
}

/** «Mac подключён до 18:40» / «Mac не подключён» / «Доступ выключен»; «Нет связи» while the phone has none; «Не удалось узнать» on a failure. */
export function macRowLine(input: {status: MacStatus | null | undefined; failed: boolean; offline: boolean}, now = Date.now()): string {
  if (input.offline && !input.status) return 'Нет связи';
  if (input.failed && !input.status) return 'Не удалось узнать';
  if (!input.status) return '…';
  if (!input.status.available) return 'Доступ выключен';
  const devices = input.status.devices ?? [], on = devices.find(device => device.connected && device.mode === 'standing');
  if (on) return on.deadlineAt ? `Mac подключён до ${clockText(on.deadlineAt, now)}` : 'Mac подключён';
  return devices.some(device => device.connected) ? 'Mac подключён' : 'Mac не подключён';
}

/* ───────────── C50 Доступ ИИ к Mac ───────────── */
export const MAC_STOPPED = 'ИИ на Mac остановлен. Включить можно только на Mac';
export const MAC_OFFLINE_STOP = 'Без связи остановить нельзя';
export const MAC_NOTHING_TO_STOP = 'Сейчас нечего останавливать';
export const MAC_ONLY_ON_MAC = 'Включить доступ можно только на Mac: Gora → Настройки → Безопасность → «Доступ ИИ к Mac». С телефона его можно только остановить.';
export const MAC_OLD_SERVER = 'Сервер ещё не знает о доступе к Mac, обновите Gora на сервере';
export const MAC_LOG_EMPTY = 'Пока ничего. Здесь будут команды, правки файлов, клики и запросы доступа, без набранного текста и содержимого файлов';
export const MAC_LOG_STEP = 40;
export const MAC_LOG_MAX = 200;
const RESULT_WORDS: Record<string, string> = {success: 'Выполнено', approved: 'Разрешено', rejected: 'Отказано', denied: 'Отказано', error: 'Ошибка', pending: 'Ждёт', stopped: 'Остановлено', unknown: 'Неизвестно'};
export const resultWord = (result: string) => RESULT_WORDS[result] ?? 'Неизвестно';
/** The toast after «Остановить ИИ на Mac»: the spec's sentence when something was stopped, the honest one when there was nothing to. */
export const stopToast = (result: {available: boolean; devices: number}, fallback: string) => result.available && result.devices ? MAC_STOPPED : fallback;
/** The button stops something only when a mode, a grant or a connected device is there; without it the reason stands under the button. */
export function stopReason(input: {available: boolean; standing: boolean; grants: number; devices: number; offline: boolean; stopping: boolean}): string | null {
  if (input.offline) return MAC_OFFLINE_STOP;
  if (input.available && (input.standing || input.grants > 0 || input.devices > 0)) return null;
  return MAC_NOTHING_TO_STOP;
}
