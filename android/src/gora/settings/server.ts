import type {EnrollmentInfo, SessionView} from '../contracts';
import {ROLE_LABELS} from './devices';
import {problemRow} from './problem';

/**
 * «Сервер Gora» (C02) and «Сведения для поддержки» (C03): the state of the link in words, the saved connections other than the active
 * one, the switch with its 8-second wait, the facts a person reads out to the support. Pure functions; the screens only draw them.
 */
export const SWITCH_TIMEOUT_MS = 8000;
export const shortId = (id: string | null | undefined) => id ? id.slice(0, 8) : '–';

export type LinkState = {tone: 'success' | 'warning' | 'danger'; title: string; detail: string; icon: 'check-circle' | 'alert'};
/** The block under the header: a dot of the tone, «На связи» / «Подключаемся…» / «Нет связи» and one muted line. */
export function linkState(session: Pick<SessionView, 'phase' | 'problem' | 'busy' | 'restoring'> & {offline?: boolean}, checkedAt: number | null, now = Date.now()): LinkState {
  const problem = problemRow(session);
  if (!problem) return {tone: 'success', icon: 'check-circle', title: 'На связи', detail: checkedAt ? `Зашифрованное соединение. Проверено ${checkedAgo(checkedAt, now)}` : 'Зашифрованное соединение'};
  if (problem.key === 'connecting') return {tone: 'warning', icon: 'alert', title: 'Подключаемся…', detail: 'Это займёт несколько секунд'};
  if (problem.key === 'newer') return {tone: 'warning', icon: 'alert', title: 'Нет связи', detail: 'Сервер новее приложения: обновите приложение'};
  if (problem.key === 'revoked') return {tone: 'danger', icon: 'alert', title: 'Телефон отключён', detail: 'Подключите его заново'};
  return {tone: problem.tone, icon: 'alert', title: 'Нет связи', detail: problem.key === 'offline' ? 'Проверьте интернет' : 'Сервер не отвечает'};
}
export function checkedAgo(at: number, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  return minutes < 1 ? 'только что' : minutes < 60 ? `${minutes} мин назад` : `${Math.floor(minutes / 60)} ч назад`;
}
export const checkedAtText = (at: number) => {const date = new Date(at); return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;};
export const latencyText = (ms: number) => `Связь в порядке, ${Math.max(1, Math.round(ms))} мс`;
/** `protocol` only on a mismatch: the phone refuses a server of another protocol, so the row shows when the connection says so. */
export const protocolRow = (session: Pick<SessionView, 'problem'>): {text: string; toUpdates: boolean} | null =>
  session.problem === 'PROTOCOL_VERSION' ? {text: 'Сервер новее приложения: обновите приложение', toUpdates: true} : null;

/** A saved connection that is not the active one (C02 «Другие серверы»): the server, then «Профиль … · этот телефон …». */
export type OtherServer = {id: string; title: string; line: string};
export const hostTitle = (info: EnrollmentInfo) => info.host?.trim() || info.server || 'Сервер Gora';
export const otherServers = (list: EnrollmentInfo[]): OtherServer[] => list.filter(item => !item.active).map(item => ({id: item.id, title: hostTitle(item), line: `Профиль ${shortId(item.profile)} · этот телефон ${shortId(item.device)}`}));
export const activeServer = (list: EnrollmentInfo[]): EnrollmentInfo | null => list.find(item => item.active) ?? null;
export const NO_OTHER_SERVERS = 'Других серверов нет. Чтобы работать с другим, добавьте его.';
export const forgetTitle = (host: string) => `Забыть подключение к ${host}?`;
export const FORGET_TEXT = 'Ключ этого телефона для сервера будет стёрт на телефоне. Сервер не узнает об этом: отключить устройство там можно в Устройствах на компьютере.';
export const SWITCHING = 'Переключаемся на сервер…';
export const SWITCH_FAILED = 'Не удалось переключиться';

/**
 * Switches to another saved server and waits at most `ms`. When the server does not answer in time the switch is taken back to the
 * previous connection and the result says `timeout`: the overlay closes and the toast says it. A failure of the switch itself is `failed`.
 */
export async function switchWithTimeout(input: {switchTo: () => Promise<unknown>; back: () => Promise<unknown>; ms?: number; wait?: (ms: number) => Promise<void>}): Promise<'ok' | 'timeout' | 'failed'> {
  const ms = input.ms ?? SWITCH_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const attempt = input.switchTo().then(() => 'ok' as const, () => 'failed' as const);
  const timeout = input.wait ? input.wait(ms).then(() => 'timeout' as const) : new Promise<'timeout'>(resolve => {timer = setTimeout(() => resolve('timeout'), ms);});
  const result = await Promise.race([attempt, timeout]);
  if (timer) clearTimeout(timer);
  if (result === 'ok') return 'ok';
  // the native switch is one queue: the way back waits until the first call has finished (or failed) and only then returns
  void attempt.then(() => input.back()).catch(() => {});
  return result;
}

export type SupportInput = {
  serverId?: string | null; profileId?: string | null; deviceId?: string | null; protocol?: number | null; app?: string | null; build?: number | null; server?: string | null; role?: string | null; android?: string | null;
};
export type SupportRow = {key: string; title: string; value: string; copy: string | null};
export const SUPPORT_NOTE = 'В копию не попадают ключи, токены и пароли.';
/** The rows of the sheet: a short id on screen (the first 8), the full one copied. */
export function supportRows(input: SupportInput): SupportRow[] {
  const id = (key: string, title: string, value: string | null | undefined): SupportRow => ({key, title, value: shortId(value), copy: value ?? null});
  const plain = (key: string, title: string, value: string | null | undefined): SupportRow => ({key, title, value: value || '–', copy: value || null});
  return [
    id('server', 'Номер сервера', input.serverId), id('profile', 'Номер профиля', input.profileId), id('device', 'Номер этого телефона', input.deviceId),
    plain('protocol', 'Версия протокола', input.protocol === null || input.protocol === undefined ? null : String(input.protocol)),
    plain('app', 'Версия приложения', input.app ? `${input.app}${input.build ? ` · ${input.build}` : ''}` : null), plain('serverVersion', 'Версия сервера', input.server),
    plain('role', 'Роль телефона', input.role ? ROLE_LABELS[input.role] ?? input.role : null), plain('android', 'Android', input.android),
  ];
}
/** «ключ: значение» one per line, without secrets (ids and versions only). */
export const supportText = (rows: SupportRow[]) => rows.map(row => `${row.title}: ${row.copy ?? '–'}`).join('\n');
