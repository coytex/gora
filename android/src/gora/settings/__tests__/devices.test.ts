import type {AccessOverview, AuditEntry} from '../../contracts';
import {
  AREA_ROWS, LOG_CAPPED, ONLY_OWNER, agoText, actorLine, auditSentence, canShowMore, deviceHeaderLine, deviceKind, deviceLine, deviceOf, devicesLine, devicesOf, lastAuditLine, logCapped, logSections, nextLogLimit,
  normalizePermissions, permissionsEqual, roleBody, roleChange, roleLabel, setArea, tokenLine, tokenState, tokensLine,
} from '../devices';

const NOW = new Date(2026, 10, 20, 12, 0).getTime();
const min = (n: number) => NOW - n * 60_000, day = (n: number) => NOW - n * 86_400_000;
const raw = (id: string, label: string, preset: string, extra: Record<string, unknown> = {}) => ({id, label, platform: 'android', createdAt: day(40), lastSeenAt: min(3), revokedAt: null, role: {preset}, current: false, sessions: [], ...extra});
const overview = (): AccessOverview => ({
  devices: [raw('a', 'Pixel 8', 'owner', {current: true, sessions: [{id: 's'}]}), raw('b', 'MacBook', 'owner', {platform: 'darwin', lastSeenAt: min(40)}), raw('c', 'Планшет', 'viewer', {lastSeenAt: day(2)}), raw('d', 'Samsung', 'projects', {revokedAt: day(11)})] as never,
  ownerCount: 2, audit: [],
});

describe('C06 devices of the server', () => {
  it('this phone first, then who is online, then the last seen; the revoked are apart', () => {
    const devices = devicesOf(overview(), 'a');
    expect(devices.active.map(row => row.id)).toEqual(['a', 'b', 'c']);
    expect(devices.revoked.map(row => row.id)).toEqual(['d']);
    expect(devices.detailed).toBe(true);
    expect(devices.ownerCount).toBe(2);
  });
  it('the line of a device: role and presence in words', () => {
    const [self, mac, tablet] = devicesOf(overview(), 'a').active;
    expect(deviceLine(self, NOW)).toBe('Владелец · на связи');
    expect(deviceLine(mac, NOW)).toBe('Владелец · был в сети 40 мин назад');
    expect(deviceLine(tablet, NOW)).toBe('Только просмотр · был в сети 2 дня назад');
    expect(devicesLine(devicesOf(overview(), 'a'))).toBe('3 устройства · 1 на связи');
  });
  it('knows a computer from a phone, and is tolerant of the older fields of a server', () => {
    expect(deviceKind('darwin')).toBe('laptop');
    expect(deviceKind('android')).toBe('smartphone');
    expect(deviceOf({id: 'x', label: ' ', online: true} as never)).toMatchObject({label: 'Без названия', online: true, preset: null});
    expect(deviceOf({label: 'no id'} as never)).toBeNull();
    const bare = devicesOf([{id: 'x', label: 'Старый', connected: true}, {id: 'y', label: 'Отозван', revoked: true}] as never);
    expect(bare.detailed).toBe(false);
    expect(bare.ownerCount).toBeNull();
    expect(bare.active.map(row => row.id)).toEqual(['x']);
    expect(deviceLine(bare.active[0], NOW)).toBe('на связи');
  });
  it('the header line of a device page', () => {
    const [self, mac] = devicesOf(overview(), 'a').active;
    expect(deviceHeaderLine(self, NOW)).toBe('Это устройство');
    expect(deviceHeaderLine(mac, NOW)).toMatch(/^Компьютер · был в сети 40 мин назад · подключён \d+ \S+$/);
  });
  it('relative time: now, minutes, hours, yesterday, days, then a date', () => {
    expect(agoText(NOW - 20_000, NOW)).toBe('только что');
    expect(agoText(min(5), NOW)).toBe('5 мин назад');
    expect(agoText(NOW - 3 * 3_600_000, NOW)).toBe('3 ч назад');
    expect(agoText(day(1), NOW)).toBe('вчера');
    expect(agoText(day(3), NOW)).toBe('3 дня назад');
    expect(agoText(day(20), NOW)).toMatch(/^\d+ \S+$/);
  });
});

describe('C07 who may change what', () => {
  const [self, mac, tablet] = devicesOf(overview(), 'a').active;
  it('the same role is nothing; a plain change applies at once', () => {
    expect(roleChange({row: tablet, next: 'viewer', ownerCount: 2})).toEqual({kind: 'none'});
    expect(roleChange({row: tablet, next: 'projects', ownerCount: 2})).toEqual({kind: 'apply'});
  });
  it('the last owner cannot be lowered', () => {
    expect(roleChange({row: mac, next: 'viewer', ownerCount: 1})).toEqual({kind: 'blocked', reason: ONLY_OWNER});
    expect(roleChange({row: self, next: 'projects', ownerCount: 1})).toEqual({kind: 'blocked', reason: ONLY_OWNER});
  });
  it('lowering this phone and making another device an owner ask first, with the words of the spec', () => {
    const lower = roleChange({row: self, next: 'viewer', ownerCount: 2});
    expect(lower).toMatchObject({kind: 'confirm', title: 'Сделать этот телефон «Только просмотр»?', confirm: 'Сменить роль'});
    const promote = roleChange({row: tablet, next: 'owner', ownerCount: 2});
    expect(promote).toMatchObject({kind: 'confirm', title: 'Сделать «Планшет» владельцем?', confirm: 'Сделать владельцем'});
    expect(roleChange({row: mac, next: 'projects', ownerCount: 2})).toEqual({kind: 'apply'});
  });
  it('the role body: a preset alone, a custom set with its rights', () => {
    expect(roleBody('viewer')).toEqual({preset: 'viewer'});
    const custom = roleBody('custom') as {preset: string; permissions: {areas: Record<string, string>; fileScope: string}};
    expect(custom.preset).toBe('custom');
    expect(custom.permissions.areas.terminal).toBe('full');
    expect(roleLabel('projects')).toBe('Работа с проектами');
    expect(roleLabel(null)).toBe('Роль не известна');
  });
});

describe('C07 rights of a custom role follow the rules of the server', () => {
  const base = normalizePermissions({chats: 'full', projects: 'full', terminal: 'full', files: 'read'}, 'files-and-projects');
  it('nine areas, in the order of the spec', () => {
    expect(AREA_ROWS.map(row => row.title)).toEqual(['Чаты', 'Проекты', 'Терминал', 'Файлы', 'Жизнь', 'Настройки', 'Устройства', 'Mac', 'Личное облако']);
    expect(Object.keys(base.areas)).toHaveLength(9);
  });
  it('projects are writable only with the terminal; devices are never full', () => {
    expect(setArea(base, 'terminal', 'read').areas.projects).toBe('read');
    expect(setArea(base, 'devices', 'full')).toBe(base);
    expect(normalizePermissions({devices: 'full'}).areas.devices).toBe('read');
    expect(normalizePermissions({chats: 'bogus' as never}).areas.chats).toBe('none');
    expect(normalizePermissions({}, 'nonsense').fileScope).toBe('projects');
  });
  it('equal sets are equal, a moved segment is a change', () => {
    expect(permissionsEqual(base, {...base, areas: {...base.areas}})).toBe(true);
    expect(permissionsEqual(base, setArea(base, 'chats', 'read'))).toBe(false);
    expect(permissionsEqual(base, null)).toBe(false);
  });
});

describe('C08 the log of access', () => {
  const entry = (id: string, at: number, action: string, targetKind: string, targetId: string, detail: Record<string, unknown> | null = null, actor: string | null = 'a'): AuditEntry => ({id, at, actorDeviceId: actor, action, targetKind, targetId, detail});
  const names = (id: string | null | undefined) => ({a: 'Pixel 8', b: 'MacBook'} as Record<string, string>)[id ?? ''] ?? null;
  it('sentences in Russian, never a raw action name', () => {
    expect(auditSentence(entry('1', NOW, 'role-changed', 'device', 'b', {role: {preset: 'viewer'}}), names)).toBe('Устройство «MacBook» получило роль «Только просмотр»');
    expect(auditSentence(entry('2', NOW, 'revoked', 'device', 'b'), names)).toBe('Устройство «MacBook» отозвано');
    expect(auditSentence(entry('3', NOW, 'disconnected', 'device', 'b'), names)).toBe('Закрыты сеансы устройства «MacBook»');
    expect(auditSentence(entry('4', NOW, 'token-created', 'agent-token', 't', {name: 'ci', scopes: ['runs:start', 'runs:read']}))).toBe('Создан токен «ci»: запуск, чтение запусков');
    expect(auditSentence(entry('5', NOW, 'revoked', 'agent-token', 't', {name: 'ci'}))).toBe('Токен «ci» отозван');
    expect(auditSentence(entry('6', NOW, 'renamed', 'device', 'b', {from: 'Mac', to: 'MacBook'}), () => null)).toBe('Устройство «Mac» переименовано в «MacBook»');
    expect(auditSentence(entry('7', NOW, 'something-new', 'device', 'b'))).toBe('Изменён доступ');
    expect(auditSentence(entry('8', NOW, 'token-created', 'locked-assistant-token', 'g'))).toBe('Выпущен ключ ассистента без разблокировки');
  });
  it('who did it: a device by its name, this phone marked, the server itself', () => {
    expect(actorLine(entry('1', NOW, 'revoked', 'device', 'b'), names, 'a')).toBe('Сделал: Pixel 8 (этот телефон)');
    expect(actorLine(entry('1', NOW, 'revoked', 'device', 'b', null, 'b'), names, 'a')).toBe('Сделал: MacBook');
    expect(actorLine(entry('1', NOW, 'paired', 'device', 'b', null, null), names, 'a')).toBe('Сделал: сервер');
    expect(actorLine(entry('1', NOW, 'revoked', 'device', 'b', null, 'gone'), names, 'a')).toBeNull();
  });
  it('days: today, yesterday, a date; the filters and the device filter', () => {
    const log = [entry('1', min(30), 'role-changed', 'device', 'b'), entry('2', min(60), 'token-created', 'agent-token', 't'), entry('3', day(1), 'revoked', 'device', 'c'), entry('4', day(5), 'paired', 'device', 'b', null, null)];
    expect(logSections(log, 'all', null, NOW).map(section => [section.title, section.entries.length])).toEqual([['Сегодня', 2], ['Вчера', 1], [expect.stringMatching(/^\d+ \S+$/), 1]]);
    expect(logSections(log, 'tokens', null, NOW).flatMap(section => section.entries.map(item => item.id))).toEqual(['2']);
    expect(logSections(log, 'devices', null, NOW).flatMap(section => section.entries.map(item => item.id))).toEqual(['1', '3', '4']);
    expect(logSections(log, 'all', 'b', NOW).flatMap(section => section.entries.map(item => item.id))).toEqual(['1', '4']);
    expect(lastAuditLine(log, NOW)).toMatch(/^Последнее: сегодня, \d\d:\d\d$/);
    expect(lastAuditLine([], NOW)).toBeUndefined();
  });
  it('«Показать ещё» raises the limit 50 → 100 → 500 and stops at the cap with its own sentence', () => {
    expect(nextLogLimit(50)).toBe(100);
    expect(nextLogLimit(100)).toBe(500);
    expect(nextLogLimit(500)).toBe(500);
    expect(canShowMore(50, 50)).toBe(true);
    expect(canShowMore(30, 50)).toBe(false);
    expect(canShowMore(500, 500)).toBe(false);
    expect(logCapped(500, 500)).toBe(true);
    expect(LOG_CAPPED).toBe('Показаны последние 500 записей');
  });
});

describe('C09 agent tokens (a read-only list)', () => {
  const token = (extra: Record<string, unknown> = {}) => ({id: 't', name: 'ci', scopes: ['runs:start', 'runs:read'], createdAt: day(30), expiresAt: null, lastSeenAt: day(1), revokedAt: null, ...extra}) as never;
  it('the state by the dates, the line with the rights and the last use', () => {
    expect(tokenState(token(), NOW)).toBe('active');
    expect(tokenState(token({revokedAt: day(1)}), NOW)).toBe('revoked');
    expect(tokenState(token({expiresAt: day(1)}), NOW)).toBe('expired');
    expect(tokenLine(token(), NOW)).toMatch(/^запуск · чтение запусков · создан \d+ \S+ · последний вход вчера$/);
    expect(tokenLine(token({lastSeenAt: null}), NOW)).toMatch(/входов не было$/);
  });
  it('the count on the group row: live tokens only', () => {
    expect(tokensLine([token(), token({id: 'u', revokedAt: day(1)})], NOW)).toBe('1 токен');
    expect(tokensLine([token(), token({id: 'u'})], NOW)).toBe('2 токена');
    expect(tokensLine([token({revokedAt: day(1)})], NOW)).toBe('Нет токенов');
  });
});
