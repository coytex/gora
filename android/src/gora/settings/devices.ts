import type {AccessDevice, AccessOverview, AgentTokenRecord, AuditEntry} from '../contracts';
import {DEVICE_AREAS, PRESET_AREAS, type AreaAccess, type DeviceArea} from '../device-access';
import {plural} from './mcp';

/**
 * Devices and access (area spec C: C06 Устройства, C07 Устройство, C08 Журнал доступа, C09 Токены агентов). Pure functions of what the
 * server answered, so every wording and every rule (who may change what, the last owner, the rights of a custom role) is tested without
 * a screen. A field a server does not send is never invented: the row simply has less to say.
 */
export const ROLE_LABELS: Readonly<Record<string, string>> = {owner: 'Владелец', projects: 'Работа с проектами', viewer: 'Только просмотр', custom: 'Свой набор'};
export const ROLE_HELP: Readonly<Record<string, string>> = {
  owner: 'Всё, включая устройства и роли',
  projects: 'Чаты, проекты, терминал, файлы',
  viewer: 'Читать чаты, проекты, файлы, жизнь',
  custom: 'Выберите права сами',
};
export const ROLE_ORDER = ['owner', 'projects', 'viewer', 'custom'] as const;
export type RolePreset = (typeof ROLE_ORDER)[number];
export const roleLabel = (preset: string | null | undefined) => (preset ? ROLE_LABELS[preset] : null) ?? 'Роль не известна';

/** The nine areas of «Свой набор», in the order of the spec, with the names a person uses. */
export const AREA_ROWS: ReadonlyArray<{area: DeviceArea; title: string}> = [
  {area: 'chats', title: 'Чаты'}, {area: 'projects', title: 'Проекты'}, {area: 'terminal', title: 'Терминал'}, {area: 'files', title: 'Файлы'}, {area: 'hub', title: 'Жизнь'},
  {area: 'settings', title: 'Настройки'}, {area: 'devices', title: 'Устройства'}, {area: 'mac', title: 'Mac'}, {area: 'vault', title: 'Личное облако'},
];
export const LEVEL_OPTIONS: ReadonlyArray<{value: AreaAccess; label: string}> = [{value: 'none', label: 'Нет'}, {value: 'read', label: 'Чтение'}, {value: 'full', label: 'Полный'}];
export const LEVEL_WORDS: Readonly<Record<AreaAccess, string>> = {none: 'Нет', read: 'Чтение', full: 'Полный'};
export const FILE_SCOPES = [{value: 'server', label: 'Весь сервер'}, {value: 'files-and-projects', label: 'Файлы и проекты'}, {value: 'projects', label: 'Только проекты'}] as const;
export type FileScope = (typeof FILE_SCOPES)[number]['value'];
export const fileScopeLabel = (scope: string | null | undefined) => FILE_SCOPES.find(item => item.value === scope)?.label ?? 'Только проекты';

export type Permissions = {areas: Record<DeviceArea, AreaAccess>; fileScope: FileScope};
const isLevel = (value: unknown): value is AreaAccess => value === 'none' || value === 'read' || value === 'full';
const isScope = (value: unknown): value is FileScope => FILE_SCOPES.some(item => item.value === value);

/** The server's rule for a custom role, mirrored so the editor never shows what the server would change: projects are writable only with the terminal. */
export function normalizePermissions(areas: Partial<Record<DeviceArea, AreaAccess>>, fileScope?: string | null): Permissions {
  const next = Object.fromEntries(DEVICE_AREAS.map(area => [area, isLevel(areas[area]) ? areas[area]! : 'none'])) as Record<DeviceArea, AreaAccess>;
  if (next.devices === 'full') next.devices = 'read';
  if (next.projects === 'full' && next.terminal !== 'full') next.projects = 'read';
  return {areas: next, fileScope: isScope(fileScope) ? fileScope : 'projects'};
}

export type DeviceRow = {
  id: string; label: string; kind: 'smartphone' | 'laptop'; preset: string | null; permissions: Permissions | null; online: boolean; current: boolean;
  lastSeenAt: number | null; createdAt: number | null; revokedAt: number | null;
};
export const deviceKind = (platform?: string | null): 'smartphone' | 'laptop' => /mac|darwin|win|linux|desktop|electron|laptop/i.test(platform ?? '') ? 'laptop' : 'smartphone';

/** One device of the server's answer, tolerant of the older `online`/`connected`/`revoked` fields. */
export function deviceOf(raw: AccessDevice): DeviceRow | null {
  const id = raw.id ?? raw.deviceId;
  if (!id) return null;
  const preset = raw.role?.preset ?? null;
  const base = raw.permissions ?? raw.role?.permissions ?? null;
  const permissions = preset && preset in PRESET_AREAS && !base?.areas ? {areas: {...PRESET_AREAS[preset as keyof typeof PRESET_AREAS]}, fileScope: (preset === 'owner' ? 'server' : 'files-and-projects') as FileScope}
    : base?.areas ? normalizePermissions(base.areas, base.fileScope) : null;
  const sessions = Array.isArray(raw.sessions) ? raw.sessions.length : 0;
  return {
    id, label: (raw.label ?? '').trim() || 'Без названия', kind: deviceKind(raw.platform), preset, permissions,
    online: sessions > 0 || raw.online === true || raw.connected === true, current: raw.current === true,
    lastSeenAt: typeof raw.lastSeenAt === 'number' ? raw.lastSeenAt : null, createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : null,
    revokedAt: typeof raw.revokedAt === 'number' ? raw.revokedAt : raw.revoked ? 0 : null,
  };
}
export type Devices = {active: DeviceRow[]; revoked: DeviceRow[]; ownerCount: number | null; /** the roles and sessions are there (not the bare fallback list) */ detailed: boolean; audit: AuditEntry[]};
export function devicesOf(raw: AccessOverview | AccessDevice[] | null | undefined, selfId?: string | null): Devices {
  const list = Array.isArray(raw) ? raw : raw?.devices ?? [];
  const rows = list.map(deviceOf).filter((row): row is DeviceRow => !!row).map(row => selfId && row.id === selfId ? {...row, current: true} : row);
  const active = rows.filter(row => row.revokedAt === null).sort((a, b) => Number(b.current) - Number(a.current) || Number(b.online) - Number(a.online) || (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0));
  const revoked = rows.filter(row => row.revokedAt !== null).sort((a, b) => (b.revokedAt ?? 0) - (a.revokedAt ?? 0));
  const detailed = !Array.isArray(raw) && !!raw?.devices && list.some(item => !!item.role);
  const ownerCount = !Array.isArray(raw) && typeof raw?.ownerCount === 'number' ? raw.ownerCount : detailed ? active.filter(row => row.preset === 'owner').length : null;
  return {active, revoked, ownerCount, detailed, audit: Array.isArray(raw) ? [] : raw?.audit ?? []};
}

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const pad = (value: number) => String(value).padStart(2, '0');
export const shortDate = (at: number) => {const date = new Date(at); return `${date.getDate()} ${MONTHS[date.getMonth()]}`;};
export const clock = (at: number) => {const date = new Date(at); return `${pad(date.getHours())}:${pad(date.getMinutes())}`;};
const dayStart = (at: number) => {const date = new Date(at); return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();};
/** «только что», «5 мин назад», «3 ч назад», «вчера», «2 дня назад», then the date. */
export function agoText(at: number, now = Date.now()): string {
  const diff = Math.max(0, now - at), minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return 'только что';
  if (minutes < 60) return `${minutes} мин назад`;
  const days = Math.round((dayStart(now) - dayStart(at)) / 86_400_000);
  if (days === 0) return `${Math.floor(minutes / 60)} ч назад`;
  if (days === 1) return 'вчера';
  if (days < 7) return `${days} ${plural(days, 'день', 'дня', 'дней')} назад`;
  return shortDate(at);
}
const seen = (row: DeviceRow, now: number) => row.online ? 'на связи' : row.lastSeenAt ? `был в сети ${agoText(row.lastSeenAt, now)}` : 'в сети не был';
/** «Владелец · на связи» / «Работа с проектами · был в сети 2 дня назад». The bare fallback list has no roles: only the presence. */
export const deviceLine = (row: DeviceRow, now = Date.now()) => [row.preset ? roleLabel(row.preset) : null, seen(row, now)].filter(Boolean).join(' · ');
/** The line under the header of C07: «Телефон · на связи сейчас · подключён 12 окт». */
export function deviceHeaderLine(row: DeviceRow, now = Date.now()): string {
  if (row.current) return 'Это устройство';
  const kind = row.kind === 'laptop' ? 'Компьютер' : 'Телефон';
  return [kind, row.online ? 'на связи сейчас' : row.lastSeenAt ? `был в сети ${agoText(row.lastSeenAt, now)}` : null, row.createdAt ? `подключён ${shortDate(row.createdAt)}` : null].filter(Boolean).join(' · ');
}
export const devicesLine = (devices: Devices): string => {
  const total = devices.active.length, online = devices.active.filter(row => row.online).length;
  if (!total) return 'Нет устройств';
  return `${total} ${plural(total, 'устройство', 'устройства', 'устройств')}${online ? ` · ${online} на связи` : ''}`;
};

/** What changing a role of a device needs asking first (§0.5): lowering this phone, making another device an owner. A change of a role to the same one is nothing. */
export type RoleChange = {kind: 'none'} | {kind: 'blocked'; reason: string} | {kind: 'apply'} | {kind: 'confirm'; title: string; text: string; confirm: string};
export const ONLY_OWNER = 'Это единственный владелец';
export function roleChange(input: {row: DeviceRow; next: string; ownerCount: number | null}): RoleChange {
  const {row, next, ownerCount} = input;
  if (row.preset === next && next !== 'custom') return {kind: 'none'};
  if (row.preset === 'owner' && next !== 'owner' && ownerCount !== null && ownerCount <= 1) return {kind: 'blocked', reason: ONLY_OWNER};
  if (row.current && row.preset === 'owner' && next !== 'owner') {
    return {kind: 'confirm', title: `Сделать этот телефон «${roleLabel(next)}»?`, text: 'Вы больше не сможете менять роли и устройства с этого телефона. Вернуть можно на компьютере или с другого устройства-владельца.', confirm: 'Сменить роль'};
  }
  if (next === 'owner' && row.preset !== 'owner') return {kind: 'confirm', title: `Сделать «${row.label}» владельцем?`, text: 'Устройство получит полный доступ, включая отзыв других устройств.', confirm: 'Сделать владельцем'};
  return {kind: 'apply'};
}
export const REVOKE_TEXT = 'Устройство потеряет доступ к серверу сразу. Вернуть доступ можно только новым ключом подключения.';
export const revokeTitle = (row: DeviceRow) => `Отозвать «${row.label}»?`;

/** The role body the server wants: a preset, or `custom` with the rights. */
export const roleBody = (preset: string, permissions?: Permissions | null) => preset === 'custom' ? {preset, permissions: permissions ?? normalizePermissions(PRESET_AREAS.projects, 'files-and-projects')} : {preset};
export const permissionsEqual = (a: Permissions | null, b: Permissions | null) => !!a && !!b && a.fileScope === b.fileScope && DEVICE_AREAS.every(area => a.areas[area] === b.areas[area]);
/** The rights of the editor after one segment moved; the rules of the server follow (projects need the terminal). */
export function setArea(value: Permissions, area: DeviceArea, level: AreaAccess): Permissions {
  if (area === 'devices' && level === 'full') return value;
  return normalizePermissions({...value.areas, [area]: level}, value.fileScope);
}
export const SELF_CHANGE_NOTE = 'Права этого телефона меняет другое устройство-владелец';

/* ───────────── C08 Журнал доступа ───────────── */
export type LogFilter = 'all' | 'devices' | 'tokens';
export const LOG_FILTERS: ReadonlyArray<{value: LogFilter; label: string}> = [{value: 'all', label: 'Все'}, {value: 'devices', label: 'Устройства'}, {value: 'tokens', label: 'Токены'}];
export const LOG_STEPS = [50, 100, 500] as const;
export const LOG_MAX = 500;
export const nextLogLimit = (limit: number) => LOG_STEPS.find(step => step > limit) ?? LOG_MAX;
/** «Показать ещё» is there while the last page was full and the cap is not reached. */
export const canShowMore = (count: number, limit: number) => count >= limit && limit < LOG_MAX;
export const logCapped = (count: number, limit: number) => count >= LOG_MAX && limit >= LOG_MAX;

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null;
export type Names = (id: string | null | undefined) => string | null;
/** One entry as a Russian sentence; unknown actions become a calm general line, never a raw action name. */
export function auditSentence(entry: AuditEntry, nameOf: Names = () => null): string {
  const detail = entry.detail ?? {};
  const target = nameOf(entry.targetId) ?? text(detail.label) ?? text(detail.to) ?? text(detail.name);
  const quoted = target ? `«${target}»` : null;
  const token = entry.targetKind === 'agent-token', locked = entry.targetKind === 'locked-assistant-token';
  switch (entry.action) {
    case 'role-changed': {
      const role = text((detail.role as {preset?: string} | undefined)?.preset ?? detail.preset ?? detail.to);
      return quoted ? `Устройство ${quoted}${role && ROLE_LABELS[role] ? ` получило роль «${ROLE_LABELS[role]}»` : ': роль изменена'}` : 'Изменена роль устройства';
    }
    case 'renamed': {const from = text(detail.from); return quoted ? `Устройство${from ? ` «${from}»` : ''} переименовано в ${quoted}` : 'Устройство переименовано';}
    case 'disconnected': return quoted ? `Закрыты сеансы устройства ${quoted}` : 'Закрыты сеансы устройства';
    case 'revoked': return token ? `Токен${quoted ? ` ${quoted}` : ''} отозван` : locked ? 'Отозван ключ ассистента без разблокировки' : `Устройство${quoted ? ` ${quoted}` : ''} отозвано`;
    case 'paired': return `Подключено устройство${quoted ? ` ${quoted}` : ''}`;
    case 'pairing-issued': return 'Выпущен ключ подключения нового устройства';
    case 'token-created': {
      const scopes = Array.isArray(detail.scopes) ? detail.scopes.map(scope => SCOPE_WORDS[String(scope)] ?? null).filter(Boolean).join(', ') : '';
      return token ? `Создан токен${quoted ? ` ${quoted}` : ''}${scopes ? `: ${scopes}` : ''}` : locked ? 'Выпущен ключ ассистента без разблокировки' : 'Создан токен';
    }
    default: return 'Изменён доступ';
  }
}
export const auditKind = (entry: AuditEntry): Exclude<LogFilter, 'all'> => entry.targetKind === 'device' ? 'devices' : 'tokens';
export function logSections(entries: AuditEntry[], filter: LogFilter, deviceId: string | null, now = Date.now()): Array<{title: string; entries: AuditEntry[]}> {
  const shown = entries.filter(entry => (filter === 'all' || auditKind(entry) === filter) && (!deviceId || entry.targetId === deviceId || entry.actorDeviceId === deviceId));
  const sections: Array<{title: string; entries: AuditEntry[]}> = [];
  for (const entry of shown) {
    const days = Math.round((dayStart(now) - dayStart(entry.at)) / 86_400_000), title = days <= 0 ? 'Сегодня' : days === 1 ? 'Вчера' : shortDate(entry.at);
    const last = sections[sections.length - 1];
    if (last?.title === title) last.entries.push(entry); else sections.push({title, entries: [entry]});
  }
  return sections;
}
export const lastAuditLine = (entries: AuditEntry[], now = Date.now()) => {
  const last = entries[0];
  if (!last) return undefined;
  const days = Math.round((dayStart(now) - dayStart(last.at)) / 86_400_000);
  return `Последнее: ${days <= 0 ? 'сегодня' : days === 1 ? 'вчера' : shortDate(last.at)}, ${clock(last.at)}`;
};
export const actorLine = (entry: AuditEntry, nameOf: Names, selfId?: string | null) => {
  if (!entry.actorDeviceId) return 'Сделал: сервер';
  const name = nameOf(entry.actorDeviceId);
  return name ? `Сделал: ${name}${entry.actorDeviceId === selfId ? ' (этот телефон)' : ''}` : null;
};
export const LOG_EMPTY = 'Пока пусто. Здесь появятся записи о ролях, подключениях и токенах.';
export const LOG_CAPPED = 'Показаны последние 500 записей';

/* ───────────── C09 Токены агентов ───────────── */
/** The rights a new token may get, in the order of the sheet, each with its words (C09). */
export const TOKEN_SCOPES: ReadonlyArray<{scope: string; title: string; line: string}> = [
  {scope: 'runs:start', title: 'Запускать ходы', line: 'Отправлять сообщения в беседы и задачи проектов'},
  {scope: 'runs:cancel', title: 'Останавливать запуски', line: 'Прерывать идущие запуски и задачи'},
  {scope: 'runs:read', title: 'Читать состояние запусков', line: 'Видеть ход и итог запуска'},
  {scope: 'tasks:read', title: 'Читать проекты и задачи', line: 'Видеть проекты и их задачи'},
  {scope: 'chats:read', title: 'Читать беседы', line: 'Видеть переписку бесед'},
  {scope: 'models:read', title: 'Читать список моделей', line: 'Проверять название модели перед запуском'},
];
/** What the server gives a token that names no rights. */
export const TOKEN_DEFAULT_SCOPES = ['runs:start', 'runs:read', 'tasks:read', 'chats:read', 'models:read'];
export const TOKEN_TERMS: ReadonlyArray<{value: string; label: string; days: number | null}> = [
  {value: '30', label: '30 дней', days: 30}, {value: '90', label: '90 дней', days: 90}, {value: '365', label: '1 год', days: 365}, {value: 'none', label: 'Без срока', days: null},
];
export const TOKEN_ONCE = 'Токен показывается один раз. Потом его не восстановить, только выпустить новый.';
export const TOKEN_REVOKE_TEXT = 'Всё, что работает по этому токену, перестанет работать сразу.';
export const tokenRevokeTitle = (token: AgentTokenRecord) => `Отозвать токен «${token.name}»?`;
export const scopeTitle = (scope: string) => TOKEN_SCOPES.find(item => item.scope === scope)?.title ?? null;
/** The facts of the token sheet, one per line. */
export const tokenFacts = (token: AgentTokenRecord, now = Date.now()): Array<{title: string; value: string}> => [
  {title: 'Создан', value: shortDate(token.createdAt)},
  {title: 'Истекает', value: token.expiresAt ? shortDate(token.expiresAt) : 'Без срока'},
  {title: 'Последний вход', value: token.lastSeenAt ? agoText(token.lastSeenAt, now) : 'входов не было'},
];
export const tokenCreateBody = (name: string, scopes: string[], days: number | null) => ({name: name.trim(), scopes, ...(days ? {ttlDays: days} : {})});
export const SCOPE_WORDS: Readonly<Record<string, string>> = {'runs:start': 'запуск', 'runs:cancel': 'остановка', 'runs:read': 'чтение запусков', 'tasks:read': 'чтение задач', 'chats:read': 'чтение бесед', 'models:read': 'чтение моделей'};
export const tokenState = (token: AgentTokenRecord, now = Date.now()): 'active' | 'revoked' | 'expired' => token.revokedAt ? 'revoked' : token.expiresAt && token.expiresAt <= now ? 'expired' : 'active';
export const TOKEN_STATE_WORDS = {active: '', revoked: 'Отозван', expired: 'Истёк'} as const;
export const tokenLine = (token: AgentTokenRecord, now = Date.now()) => [
  token.scopes.map(scope => SCOPE_WORDS[scope] ?? null).filter(Boolean).join(' · ') || null, `создан ${shortDate(token.createdAt)}`, token.lastSeenAt ? `последний вход ${agoText(token.lastSeenAt, now)}` : 'входов не было',
].filter(Boolean).join(' · ');
export const tokensLine = (tokens: AgentTokenRecord[], now = Date.now()) => {
  const live = tokens.filter(token => tokenState(token, now) === 'active').length;
  return live ? `${live} ${plural(live, 'токен', 'токена', 'токенов')}` : 'Нет токенов';
};
export const TOKENS_NOTE = 'Токен позволяет скрипту или другому агенту управлять Gora с теми правами, которые вы выберете. Нужен для команды `gora` в терминале.';
