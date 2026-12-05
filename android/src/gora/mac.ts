import {call, errorCode, failureText, rpcPath, serverMessage} from '../native';

/**
 * 2.0.0-beta.38 «Mac» (server mac-access: macExecutor.status / activity / stopAll, owner devices only). The phone shows whether
 * the Mac is connected, its mode («По запросу» / «Постоянный доступ» until when), what the AI did there, and «Стоп». Turning
 * access on stays on the Mac itself: no procedure here creates or extends a grant.
 */
export type MacMode = 'standing' | 'on-request' | 'unknown' | 'offline';
export type MacGrant = {grantId: string; scopes: string[]; state: string; standing: boolean; remainingMs: number; runId?: string; chatId?: string};
/** `stopPending`: «Стоп» was sent and the Mac has not confirmed it yet (the server then hides a standing mode: `mode` reads 'unknown'). */
export type MacDevice = {deviceId: string; connected: boolean; mode: MacMode; scopes: string[]; deadlineAt: number | null; vaultPaused: boolean; activeGrants: number; grants: MacGrant[]; stopPending?: boolean};
export type MacStatus = {available: boolean; connected: boolean; devices?: MacDevice[]};
export type MacActivity = {id: string; at: number; kind: 'command' | 'access' | 'stop'; deviceId: string; runId?: string; chatId?: string; grantId?: string; scope?: string; op?: string;
  summary: string; result: 'success' | 'error' | 'rejected' | 'unknown' | 'pending' | 'approved' | 'denied' | 'stopped'; code?: string; standing?: boolean; durationMs?: number};
export type StopResult = {available: boolean; devices: number; revoked: number; delivered: number};

export const MAC_STATUS = rpcPath('macExecutor.status', {});
export const macActivityPath = (limit = 40) => rpcPath('macExecutor.activity', {limit});
export const stopMac = () => call<StopResult>('macExecutor.stopAll', {source: 'phone'}, true);

export const SCOPE_LABEL: Record<string, string> = {
  terminal: 'Терминал', 'files.rw': 'Файлы в домашней папке', 'ui.app': 'Управление приложениями', 'ui.browser': 'Браузер',
  'install.typed': 'Установка программ', 'computer.full': 'Весь компьютер',
};
const OP_LABEL: Record<string, string> = {
  'terminal.spawn': 'Команда', 'terminal.stdin': 'Ввод в команду', 'files.read': 'Прочитал файл', 'files.write': 'Записал файл', 'files.move': 'Переместил',
  'files.list': 'Список папки', 'files.stat': 'Сведения о файле', 'files.mkdir': 'Создал папку', 'files.trash': 'В корзину', 'ui.click': 'Клик', 'ui.move': 'Курсор',
  'ui.scroll': 'Прокрутка', 'ui.type': 'Набрал текст', 'ui.key': 'Клавиши', 'ui.inspect': 'Осмотрел окно', 'ui.screenshot': 'Снимок экрана',
  'ui.stream.start': 'Начал смотреть экран', 'ui.stream.stop': 'Перестал смотреть экран', 'browser.navigate': 'Открыл адрес', 'browser.click': 'Клик в браузере',
  'browser.type': 'Ввод в браузере', 'browser.screenshot': 'Снимок браузера', 'install.run': 'Установка',
};
export const RESULT_LABEL: Record<MacActivity['result'], string> = {
  success: 'выполнено', error: 'ошибка', rejected: 'отклонено', unknown: 'неизвестно', pending: 'ждёт', approved: 'разрешено', denied: 'запрещено', stopped: 'остановлено',
};
export const resultTone = (result: MacActivity['result']): 'success' | 'danger' | 'warning' | 'neutral' =>
  result === 'success' || result === 'approved' ? 'success' : result === 'error' || result === 'rejected' || result === 'denied' ? 'danger' : result === 'pending' || result === 'stopped' ? 'warning' : 'neutral';

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const pad = (value: number) => String(value).padStart(2, '0');
/** 18:30 today, «завтра 09:00», «5 ноя 14:00». */
export function clockText(at: number, now = Date.now()): string {
  const date = new Date(at), today = new Date(now);
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const day = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const diff = Math.round((day(date) - day(today)) / 86_400_000);
  if (diff === 0) return hm;
  if (diff === 1) return `завтра ${hm}`;
  if (diff === -1) return `вчера ${hm}`;
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${hm}`;
}

/** `short`: the one-line state for the «Сервисы» row. */
export type MacSummary = {title: string; detail: string; short: string; tone: 'success' | 'warning' | 'neutral' | 'danger'; connected: boolean; standing: boolean; grants: number; scopes: string[]};
/** One line for the card and the «Сервисы» row: connected or not, the mode and until when. */
export function macSummary(status: MacStatus | null | undefined, now = Date.now()): MacSummary {
  const empty = {connected: false, standing: false, grants: 0, scopes: [] as string[]};
  if (!status) return {...empty, title: 'Mac', detail: 'Проверяем…', short: 'Доступ ИИ к Mac, что он делал, «Стоп»', tone: 'neutral'};
  if (!status.available) return {...empty, title: 'Mac не подключён к серверу', detail: 'На сервере выключено управление Mac.', short: 'Не подключён', tone: 'neutral'};
  const devices = status.devices ?? [];
  if (!devices.length) return {...empty, title: 'Mac не подключён', detail: 'Включите «Доступ ИИ к Mac» в Gora на Mac: Настройки → ИИ.', short: 'Не подключён — включается на Mac', tone: 'neutral'};
  const device = devices.find(item => item.connected && item.mode === 'standing') ?? devices.find(item => item.connected) ?? devices[0];
  const grants = devices.reduce((sum, item) => sum + (item.activeGrants || 0), 0);
  const scopes = device.mode === 'standing' ? device.scopes : [];
  if (!device.connected) return {...empty, grants, title: 'Mac не в сети', detail: device.stopPending ? 'Gora на Mac выключена или Mac спит. «Стоп» дойдёт, когда Mac подключится.' : 'Gora на Mac выключена или Mac спит.', short: 'Не в сети', tone: 'neutral'};
  if (device.stopPending && device.mode !== 'on-request') return {connected: true, standing: false, grants, scopes: [], title: 'Mac подключён · «Стоп» отправлен', detail: 'Ждём подтверждения от Mac.', short: '«Стоп» отправлен', tone: 'warning'};
  if (device.mode === 'standing') {
    const until = device.deadlineAt ? `до ${clockText(device.deadlineAt, now)}` : 'до выключения';
    return {connected: true, standing: true, grants, scopes, title: 'Mac подключён · постоянный доступ', detail: `ИИ может работать без вопросов ${until}${device.vaultPaused ? ' · приостановлено ради сейфа' : ''}`, short: `Постоянный доступ ${until}`, tone: 'warning'};
  }
  if (device.mode === 'on-request') return {connected: true, standing: false, grants, scopes, title: 'Mac подключён · по запросу', detail: grants ? `Активных разрешений: ${grants}` : 'Каждое действие ИИ подтверждается на Mac.', short: 'Подключён · по запросу', tone: 'success'};
  return {connected: true, standing: false, grants, scopes, title: 'Mac подключён', detail: 'Режим не известен — обновите Gora на Mac.', short: 'Подключён', tone: 'neutral'};
}

/** «Команда: npm test (в ~/site)» → title + the server's short summary (typed text and file contents are never stored). */
export function activityLine(entry: MacActivity): {title: string; detail: string} {
  if (entry.kind === 'stop') return {title: 'Стоп', detail: entry.summary || 'Все разрешения отозваны'};
  if (entry.kind === 'access') return {title: entry.standing ? 'Постоянный доступ' : 'Запрос доступа', detail: [entry.scope ? SCOPE_LABEL[entry.scope] ?? entry.scope : '', entry.summary].filter(Boolean).join(' · ')};
  return {title: (entry.op && OP_LABEL[entry.op]) || 'Действие', detail: entry.summary};
}
/** What «Стоп» did, for the toast. */
export function stopText(result: StopResult): string {
  if (!result.available) return 'На сервере нет управления Mac — останавливать нечего.';
  if (!result.devices) return 'Mac не подключён — останавливать нечего.';
  const revoked = result.revoked ? `Отозвано разрешений: ${result.revoked}.` : 'Активных разрешений не было.';
  return result.delivered ? `Остановлено. ${revoked}` : `${revoked} Mac не в сети — он получит «Стоп», когда подключится.`;
}
export function macFailureText(failure: unknown): string {
  if (serverMessage(failure)) return serverMessage(failure)!;
  const code = errorCode(failure);
  if (code === 'HTTP_404' || code === 'ITEM_NOT_FOUND') return 'Сервер ещё не знает о доступе к Mac — обновите Gora на сервере.';
  return failureText(failure);
}
