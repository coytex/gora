import React from 'react';
import renderer, {act} from 'react-test-renderer';

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockNav = {push: jest.fn(), pop: jest.fn(), pushMany: jest.fn(), popToRoot: jest.fn(), depth: 1, screens: () => [], popTo: () => false};
const mockToast = {show: jest.fn(), dismiss: jest.fn()};
const mockRpc = jest.fn();
const mockCall = jest.fn();
const mockStop = jest.fn();
const mockDisconnect = jest.fn();
const mockCopy = jest.fn();
const mockBridge = {listEnrollments: jest.fn(), switchEnrollment: jest.fn(), removeEnrollment: jest.fn(), lock: jest.fn()};
const mockWake = {available: jest.fn(), status: jest.fn(), setSettings: jest.fn()};
const mockLocked = {status: jest.fn()};
let mockSession: Record<string, unknown> = {};
let mockResources: Record<string, any> = {};
let mockPaths: string[] = [];
let mockUpdate: any = {};
let mockUpdatesAvailable = true;
jest.mock('../../../nav', () => ({useNav: () => mockNav, useScreenActive: () => true}));
jest.mock('../../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: (path: string | null) => {
  const procedure = String(path ?? '').split('?')[0];
  if (path) mockPaths.push(String(path));
  const value = path ? mockResources[procedure] : undefined, failure = value && value.__error;
  return {data: failure || value === undefined ? null : value, error: failure ? 'Не удалось' : '', code: failure?.code, status: failure?.status ?? 0, forbidden: failure?.forbidden ?? null, loading: false, refreshing: false, stale: false, reload: jest.fn(), setData: jest.fn()};
}}));
jest.mock('../../../native', () => ({...jest.requireActual('../../../native'), call: (...args: unknown[]) => mockCall(...args), bridge: {listEnrollments: (...args: unknown[]) => mockBridge.listEnrollments(...args), switchEnrollment: (...args: unknown[]) => mockBridge.switchEnrollment(...args), removeEnrollment: (...args: unknown[]) => mockBridge.removeEnrollment(...args), lock: (...args: unknown[]) => mockBridge.lock(...args)}, Native: {copyText: (...args: unknown[]) => mockCopy(...args), setSecureScreen: jest.fn()}, appVersion: () => ({name: '2.0.0-beta.48', code: 481})}));
jest.mock('../../../gora/session', () => ({useSession: () => mockSession, reconnect: jest.fn().mockResolvedValue(null), disconnectDevice: jest.fn(), applySession: jest.fn(), sessionNow: () => mockSession}));
jest.mock('../../../components/Toast', () => ({...jest.requireActual('../../../components/Toast'), useToast: () => mockToast}));
jest.mock('../../../gora/settings/rpc', () => ({rpc: (...args: unknown[]) => mockRpc(...args)}));
jest.mock('../../../gora/settings/disconnect', () => ({...jest.requireActual('../../../gora/settings/disconnect'), disconnectThisPhone: (...args: unknown[]) => mockDisconnect(...args)}));
jest.mock('../../../gora/mac', () => ({...jest.requireActual('../../../gora/mac'), stopMac: (...args: unknown[]) => mockStop(...args)}));
jest.mock('../../../gora/voice', () => ({...jest.requireActual('../../../gora/voice'), wake: {available: () => mockWake.available(), status: () => mockWake.status(), setSettings: (...args: unknown[]) => mockWake.setSettings(...args)}}));
jest.mock('../../../gora/locked', () => ({...jest.requireActual('../../../gora/locked'), lockedAssistant: {status: () => mockLocked.status()}}));
jest.mock('../../../gora/update', () => ({...jest.requireActual('../../../gora/update'), updates: {available: () => mockUpdatesAvailable}, useUpdate: () => mockUpdate}));
jest.mock('../../../components/AiMark', () => ({AiMarkTile: () => null}));
jest.mock('../../PairingScreen', () => ({PairingScreen: () => null}));

import {ServerGroupScreen, ServerScreen} from '../pages/ServerScreens';
import {DevicesScreen} from '../pages/DevicesScreen';
import {DeviceScreen} from '../pages/DeviceScreen';
import {AccessLogScreen} from '../pages/AccessLogScreen';
import {TokensScreen} from '../pages/TokensScreen';
import {SecurityScreen} from '../pages/GroupScreens';
import {MacScreen} from '../MacScreen';
import {AboutScreen} from '../pages/AboutScreen';
import {ServerUpdatesScreen} from '../pages/ServerUpdatesScreen';
import {SupportSheet} from '../pages/SupportSheet';
import {UpdateScreen} from '../UpdateScreen';
import {NO_ACCESS_TITLE} from '../../../components/NoAccess';
import {EMPTY_UPDATE} from '../../../gora/update';
import {resetAccess, roleFromWhoami, setRole} from '../../../gora/device-access';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
const healthy = {phase: 'connected', problem: null, busy: false, restoring: false, identity: {serverId: 'srv-1234567890', profileId: 'demo', deviceId: 'dev-pixel-8'}, serverLabel: 'srv / demo', enrollmentsCount: 2, activeEnrollmentId: 'e1'};
const NOW = Date.now();
const raw = (id: string, label: string, preset: string, extra: Record<string, unknown> = {}) => ({id, label, platform: 'android', createdAt: NOW - 40 * 86_400_000, lastSeenAt: NOW - 180_000, revokedAt: null, role: {preset}, current: false, sessions: [], ...extra});
const overview = (extra: Record<string, unknown> = {}) => ({
  devices: [raw('dev-pixel-8', 'Pixel 8', 'owner', {current: true, sessions: [{id: 's'}]}), raw('dev-mac', 'MacBook', 'owner', {platform: 'darwin'}), raw('dev-tab', 'Планшет', 'viewer', {lastSeenAt: NOW - 2 * 86_400_000}),
    raw('dev-old', 'Старый Redmi', 'custom', {role: {preset: 'custom', permissions: {areas: {chats: 'full', projects: 'read', terminal: 'none', files: 'read', hub: 'read', settings: 'none', devices: 'none', mac: 'none', vault: 'none'}, fileScope: 'projects'}}}),
    raw('dev-gone', 'Samsung', 'projects', {revokedAt: NOW - 9 * 86_400_000})],
  ownerCount: 2, audit: [{id: 'a1', at: NOW - 600_000, actorDeviceId: 'dev-pixel-8', action: 'role-changed', targetKind: 'device', targetId: 'dev-tab', detail: {role: {preset: 'viewer'}}}], ...extra,
});
const enrollments = [{id: 'e1', server: 'srv-1', profile: 'demo', device: 'dev-pixel-8', active: true, host: '203.0.113.10'}, {id: 'e2', server: 'srv-2', profile: '3fa2c1d0e7aa', device: 'a91b02ef44bb', active: false, host: 'home.invalid'}];
beforeEach(() => {
  jest.clearAllMocks(); resetAccess(); mockPaths = []; mockUpdatesAvailable = true;
  mockSession = {...healthy}; mockResources = {'runtime.access.overview': overview(), 'debug.getSystemInfo': {version: '1.4.2'}, 'runtime.agentTokens.list': [], 'runtime.whoami': {protocolVersion: 2}};
  mockRpc.mockResolvedValue({}); mockCall.mockResolvedValue({}); mockCopy.mockResolvedValue(true);
  mockBridge.listEnrollments.mockResolvedValue(enrollments); mockBridge.switchEnrollment.mockResolvedValue({}); mockBridge.removeEnrollment.mockResolvedValue([enrollments[0]]); mockBridge.lock.mockResolvedValue(undefined);
  mockWake.available.mockReturnValue(true); mockWake.status.mockResolvedValue({onlyUnlocked: false}); mockWake.setSettings.mockResolvedValue({onlyUnlocked: true});
  mockLocked.status.mockResolvedValue({supported: true, enabled: true, provisioned: true, stale: false, available: true});
  mockStop.mockResolvedValue({available: true, devices: 1, revoked: 2, delivered: 1}); mockDisconnect.mockResolvedValue({ok: true, serverKnows: true});
  mockUpdate = {state: {...EMPTY_UPDATE, state: 'upToDate', currentVersion: '2.0.0-beta.48', currentBuild: 481, lastCheck: NOW - 300_000}, busy: false, error: null, permissionNeeded: false, check: jest.fn(), download: jest.fn(), cancel: jest.fn(), install: jest.fn(), setPrefs: jest.fn(), dismissPermission: jest.fn(), openInstallSettings: jest.fn()};
});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.useRealTimers();});
const render = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); await act(async () => {await Promise.resolve();}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const labelled = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => typeof node.props.onPress === 'function' && String(node.props.accessibilityLabel ?? '').startsWith(label));
const has = (tree: renderer.ReactTestRenderer, label: string) => labelled(tree, label).length > 0;
const press = async (tree: renderer.ReactTestRenderer, label: string) => {const target = labelled(tree, label)[0]; if (!target) throw new Error(`no «${label}»`); await act(async () => {target.props.onPress(); await Promise.resolve();});};
const viewerRole = () => act(() => {setRole(roleFromWhoami({role: {preset: 'viewer'}}));});
const customRole = (areas: Record<string, string>) => act(() => {setRole(roleFromWhoami({role: {preset: 'custom', areas}}));});
const settle = async () => {await act(async () => {jest.advanceTimersByTime(400); await Promise.resolve();});};
const offline = () => {mockSession = {...healthy, offline: true, problem: 'NETWORK_UNCERTAIN'};};

describe('C01 Сервер и устройства', () => {
  it('the server, the devices with their count, the tokens', async () => {
    mockResources['runtime.agentTokens.list'] = [{id: 't', name: 'ci', scopes: ['runs:start'], createdAt: NOW, expiresAt: null, lastSeenAt: null, revokedAt: null}];
    const all = texts(await render(<ServerGroupScreen/>)).join('|');
    expect(all).toContain('Сервер Gora');
    expect(all).toContain('На связи');
    expect(all).toContain('Устройства');
    expect(all).toContain('4 устройства · 1 на связи');
    expect(all).toContain('1 токен');
    expect(all).not.toContain('Пригласить телефон');
  });
  it('a role without devices keeps the server row and nothing else', async () => {
    viewerRole();
    const tree = await render(<ServerGroupScreen/>);
    expect(has(tree, 'Сервер Gora')).toBe(true);
    expect(has(tree, 'Устройства')).toBe(false);
    expect(has(tree, 'Токены агентов')).toBe(false);
    expect(mockPaths.some(path => path.startsWith('runtime.access.overview'))).toBe(false);
  });
  it('a server without agent tokens does not show the row; a connection problem says «Нет связи»', async () => {
    mockResources['runtime.agentTokens.list'] = {__error: {code: 'NOT_IMPLEMENTED'}};
    mockSession = {...healthy, problem: 'TUNNEL_CLOSED'};
    const tree = await render(<ServerGroupScreen/>);
    expect(has(tree, 'Токены агентов')).toBe(false);
    expect(texts(tree).join('|')).toContain('Нет связи');
  });
  it('failed reads are said calmly, without a raw error', async () => {
    mockResources['runtime.access.overview'] = {__error: {code: 'RPC_ERROR'}};
    expect(texts(await render(<ServerGroupScreen/>)).join('|')).toContain('Не удалось прочитать');
  });
});

describe('C02 Сервер Gora', () => {
  it('the state, the address, the version and the other servers without the active one', async () => {
    const all = texts(await render(<ServerScreen/>)).join('|');
    expect(all).toContain('На связи');
    expect(all).toContain('203.0.113.10');
    expect(all).toContain('1.4.2');
    expect(all).toContain('home.invalid');
    expect(all).toContain('Профиль 3fa2c1d0 · этот телефон a91b02ef');
    expect(all).toContain('Добавить сервер Gora');
    expect(all).not.toContain('Сервер новее приложения');
  });
  it('the address copies on a tap', async () => {
    const tree = await render(<ServerScreen/>);
    await press(tree, 'Адрес сервера');
    expect(mockCopy).toHaveBeenCalledWith('203.0.113.10');
    expect(mockToast.show).toHaveBeenCalledWith('Скопировано', 'success');
  });
  it('a protocol mismatch is a warning row that leads to the update', async () => {
    mockSession = {...healthy, problem: 'PROTOCOL_VERSION'};
    const tree = await render(<ServerScreen/>);
    expect(texts(tree).join('|')).toContain('Сервер новее приложения: обновите приложение');
    await press(tree, 'Сервер новее приложения');
    expect(mockNav.push).toHaveBeenCalledTimes(1);
  });
  it('«Проверить связь» asks whoami and says the answer time', async () => {
    const tree = await render(<ServerScreen/>);
    mockCall.mockClear();
    await press(tree, 'Проверить связь');
    expect(mockCall).toHaveBeenCalledWith('runtime.whoami', {}, false);
    expect(texts(tree).join('|')).toMatch(/Связь в порядке, \d+ мс/);
  });
  it('another server: a tap switches to it; the overlay says so', async () => {
    jest.useFakeTimers();
    mockBridge.switchEnrollment.mockImplementation(() => new Promise(() => {}));
    const tree = await render(<ServerScreen/>);
    await press(tree, 'home.invalid');
    expect(mockBridge.switchEnrollment).toHaveBeenCalledWith('e2');
    expect(texts(tree)).toContain('Переключаемся на сервер…');
  });
  it('a server that does not answer in 8 seconds: back to the old one, the toast says it', async () => {
    jest.useFakeTimers();
    mockBridge.switchEnrollment.mockImplementation((id: string) => id === 'e2' ? new Promise(() => {}) : Promise.resolve({}));
    const tree = await render(<ServerScreen/>);
    await press(tree, 'home.invalid');
    await act(async () => {jest.advanceTimersByTime(8100); await Promise.resolve(); await Promise.resolve();});
    expect(mockToast.show).toHaveBeenCalledWith('Не удалось переключиться', 'error');
    expect(texts(tree)).not.toContain('Переключаемся на сервер…');
  });
  it('«…» offers «Забыть подключение»; the dialog says what happens and the word on the button is the same', async () => {
    jest.useFakeTimers();
    const tree = await render(<ServerScreen/>);
    await press(tree, 'Действия: home.invalid');
    await press(tree, 'Забыть подключение');
    await settle();
    expect(texts(tree)).toContain('Забыть подключение к home.invalid?');
    expect(texts(tree).join('|')).toContain('Сервер не узнает об этом');
    expect(mockBridge.removeEnrollment).not.toHaveBeenCalled();
    const confirm = tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel === 'Забыть подключение');
    await act(async () => {confirm[confirm.length - 1].props.onPress(); await Promise.resolve();});
    expect(mockBridge.removeEnrollment).toHaveBeenCalledWith('e2');
  });
  it('only the active connection: a calm line instead of a list; reading failed: «Повторить»', async () => {
    mockBridge.listEnrollments.mockResolvedValue([enrollments[0]]);
    expect(texts(await render(<ServerScreen/>))).toContain('Других серверов нет. Чтобы работать с другим, добавьте его.');
    mockBridge.listEnrollments.mockRejectedValue(new Error('x'));
    const tree = await render(<ServerScreen/>);
    expect(texts(tree)).toContain('Не удалось прочитать подключения');
    expect(has(tree, 'Повторить')).toBe(true);
  });
  it('«Добавить сервер Gora» opens the pairing screen', async () => {
    const tree = await render(<ServerScreen/>);
    await press(tree, 'Добавить сервер Gora');
    expect(mockNav.push).toHaveBeenCalledTimes(1);
  });
  it('without a link: «Нет связи», the list of servers still works', async () => {
    offline();
    const tree = await render(<ServerScreen/>);
    expect(texts(tree).join('|')).toContain('Нет связи');
    expect(has(tree, 'home.invalid')).toBe(true);
  });
});

describe('C06 Устройства', () => {
  it('this phone, other devices with role and presence, the revoked folded, the log', async () => {
    const tree = await render(<DevicesScreen/>);
    const all = texts(tree).join('|');
    expect(all).toContain('Pixel 8 (этот телефон)');
    expect(all).toContain('Владелец · на связи');
    expect(all).toContain('MacBook');
    expect(all).toContain('Только просмотр · был в сети 2 дня назад');
    expect(all).toContain('Отозванные · 1');
    expect(all).not.toContain('Samsung');
    expect(has(tree, 'Журнал доступа')).toBe(true);
    await press(tree, 'Отозванные');
    expect(texts(tree).join('|')).toContain('Samsung');
  });
  it('only this phone: «Других устройств нет.»', async () => {
    mockResources['runtime.access.overview'] = overview({devices: [raw('dev-pixel-8', 'Pixel 8', 'owner', {current: true})]});
    expect(texts(await render(<DevicesScreen/>))).toContain('Других устройств нет.');
  });
  it('a role without devices: the no-access state and one row, «Этот телефон»', async () => {
    viewerRole();
    const tree = await render(<DevicesScreen/>);
    expect(texts(tree)).toContain(NO_ACCESS_TITLE);
    expect(has(tree, 'Этот телефон')).toBe(true);
    await press(tree, 'Этот телефон');
    expect(mockNav.push).toHaveBeenCalledTimes(1);
  });
  it('a refusal of the server replaces the list the same way', async () => {
    mockResources['runtime.access.overview'] = {__error: {code: 'DEVICE_ROLE_FORBIDDEN', forbidden: {area: 'devices', reason: 'area', role: 'custom'}}};
    const tree = await render(<DevicesScreen/>);
    expect(texts(tree)).toContain(NO_ACCESS_TITLE);
    expect(has(tree, 'Этот телефон')).toBe(true);
  });
  it('a server without the overview: the bare list, no roles, and one sentence saying why', async () => {
    mockResources['runtime.access.overview'] = {__error: {code: 'PROCEDURE_MISSING'}};
    mockResources['runtime.listDevices'] = [{id: 'dev-pixel-8', label: 'Pixel 8', platform: 'android', lastSeenAt: NOW}, {id: 'x', label: 'Старый', platform: 'android', lastSeenAt: NOW - 86_400_000 * 3}];
    const all = texts(await render(<DevicesScreen/>)).join('|');
    expect(all).toContain('Старый');
    expect(all).toContain('Этот сервер не сообщает роли устройств');
    expect(all).not.toContain('Владелец');
  });
  it('an error is a state with «Повторить», never the raw error', async () => {
    mockResources['runtime.access.overview'] = {__error: {code: 'RPC_ERROR'}};
    const tree = await render(<DevicesScreen/>);
    expect(texts(tree).join('|')).toContain('Не удалось загрузить устройства');
    expect(has(tree, 'Повторить')).toBe(true);
  });
});

describe('C07 Устройство', () => {
  it('an owner renames, changes the role, closes sessions and can revoke another device', async () => {
    const tree = await render(<DeviceScreen deviceId="dev-mac"/>);
    expect(['Название', 'Роль', 'Закрыть сеансы', 'Журнал этого устройства', 'Отозвать устройство'].every(label => has(tree, label))).toBe(true);
    expect(texts(tree).join('|')).not.toContain('Отключить этот телефон');
    await press(tree, 'Закрыть сеансы');
    expect(mockRpc).toHaveBeenCalledWith('runtime.access.disconnect', {deviceId: 'dev-mac'});
    expect(mockToast.show).toHaveBeenCalledWith('Сеансы закрыты', 'success');
  });
  it('the role is chosen in a list with a line each and applied at once', async () => {
    const tree = await render(<DeviceScreen deviceId="dev-tab"/>);
    await press(tree, 'Роль');
    expect(texts(tree).join('|')).toContain('Чаты, проекты, терминал, файлы');
    await press(tree, 'Работа с проектами');
    expect(mockRpc).toHaveBeenCalledWith('runtime.access.setRole', {deviceId: 'dev-tab', role: {preset: 'projects'}});
  });
  it('making another device an owner asks first', async () => {
    jest.useFakeTimers();
    const tree = await render(<DeviceScreen deviceId="dev-tab"/>);
    await press(tree, 'Роль'); await press(tree, 'Владелец'); await settle();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(texts(tree)).toContain('Сделать «Планшет» владельцем?');
    const confirm = labelled(tree, 'Сделать владельцем');
    await act(async () => {confirm[confirm.length - 1].props.onPress(); await Promise.resolve();});
    expect(mockRpc).toHaveBeenCalledWith('runtime.access.setRole', {deviceId: 'dev-tab', role: {preset: 'owner'}});
  });
  it('lowering this phone asks first with the words of the spec', async () => {
    jest.useFakeTimers();
    const tree = await render(<DeviceScreen self/>);
    await press(tree, 'Роль'); await press(tree, 'Только просмотр'); await settle();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(texts(tree)).toContain('Сделать этот телефон «Только просмотр»?');
    expect(texts(tree).join('|')).toContain('Вы больше не сможете менять роли и устройства с этого телефона');
  });
  it('the last owner cannot be lowered: a warning under the row, nothing is sent', async () => {
    mockResources['runtime.access.overview'] = overview({devices: [raw('dev-pixel-8', 'Pixel 8', 'owner', {current: true}), raw('dev-tab', 'Планшет', 'viewer')], ownerCount: 1});
    const tree = await render(<DeviceScreen self/>);
    await press(tree, 'Роль'); await press(tree, 'Работа с проектами');
    expect(mockRpc).not.toHaveBeenCalled();
    expect(texts(tree)).toContain('Это единственный владелец');
  });
  it('a custom role: nine areas, a moved segment shows «Сохранить права», which sends the whole set', async () => {
    const tree = await render(<DeviceScreen deviceId="dev-old"/>);
    expect(['Чаты', 'Проекты', 'Терминал', 'Файлы', 'Жизнь', 'Настройки', 'Устройства', 'Mac', 'Личное облако'].every(title => texts(tree).includes(title))).toBe(true);
    expect(has(tree, 'Сохранить права')).toBe(false);
    const reads = tree.root.findAll(node => node.props.accessibilityLabel === 'Чтение' && typeof node.props.onPress === 'function');
    await act(async () => {reads[2].props.onPress();});
    expect(has(tree, 'Сохранить права')).toBe(true);
    await press(tree, 'Сохранить права');
    const call = mockRpc.mock.calls.find(item => item[0] === 'runtime.access.setRole')!;
    expect(call[1].role.preset).toBe('custom');
    expect(call[1].role.permissions.areas.terminal).toBe('read');
    expect(Object.keys(call[1].role.permissions.areas)).toHaveLength(9);
  });
  it('a write that the server refuses is a plain toast, not a raw error', async () => {
    mockRpc.mockRejectedValue({code: 'DEVICE_ROLE_FORBIDDEN', detail: 'area=devices;reason=read-only;role=custom'});
    const tree = await render(<DeviceScreen deviceId="dev-mac"/>);
    await press(tree, 'Закрыть сеансы');
    expect(mockToast.show).toHaveBeenCalledWith('Недостаточно прав: нужно «Устройства» — полный доступ', 'error');
  });
  it('revoking another device is a dialog with the word on the button', async () => {
    jest.useFakeTimers();
    const tree = await render(<DeviceScreen deviceId="dev-mac"/>);
    await press(tree, 'Отозвать устройство'); await settle();
    expect(texts(tree)).toContain('Отозвать «MacBook»?');
    expect(mockRpc).not.toHaveBeenCalled();
    const confirm = labelled(tree, 'Отозвать устройство');
    await act(async () => {confirm[confirm.length - 1].props.onPress(); await Promise.resolve();});
    expect(mockRpc).toHaveBeenCalledWith('runtime.access.revokeDevice', {deviceId: 'dev-mac'});
    expect(mockNav.pop).toHaveBeenCalled();
  });
  it('a role that is not an owner only looks: no changing rows, one line why', async () => {
    customRole({chats: 'full', devices: 'read', settings: 'read'});
    const tree = await render(<DeviceScreen deviceId="dev-mac"/>);
    expect(has(tree, 'Закрыть сеансы')).toBe(false);
    expect(has(tree, 'Отозвать устройство')).toBe(false);
    expect(has(tree, 'Роль')).toBe(false);
    expect(texts(tree)).toContain('Только просмотр: менять может владелец');
  });
  it('this phone: «Отключить этот телефон» opens a dialog, the button is a verb', async () => {
    const tree = await render(<DeviceScreen self/>);
    await press(tree, 'Отключить этот телефон');
    expect(texts(tree)).toContain('Отключить этот телефон?');
    await press(tree, 'Отключить телефон');
    expect(mockDisconnect).toHaveBeenCalledTimes(1);
  });
  it('the only owner cannot disconnect: a warning and a button that is off', async () => {
    mockResources['runtime.access.overview'] = overview({devices: [raw('dev-pixel-8', 'Pixel 8', 'owner', {current: true})], ownerCount: 1});
    const tree = await render(<DeviceScreen self/>);
    await press(tree, 'Отключить этот телефон');
    expect(texts(tree).join('|')).toContain('Вы единственный владелец');
    const button = tree.root.findAll(node => node.props.accessibilityLabel === 'Отключить телефон' && typeof node.props.onPress === 'function')[0];
    expect(button.props.disabled || button.props.accessibilityState?.disabled).toBeTruthy();
  });
  it('without a link the changes are off but «Отключить этот телефон» stays, with its own line', async () => {
    offline();
    const tree = await render(<DeviceScreen self/>);
    expect(has(tree, 'Роль')).toBe(false);
    await press(tree, 'Отключить этот телефон');
    expect(texts(tree)).toContain('Без связи сервер узнает об этом позже.');
  });
  it('a role without devices opens this phone reduced to the role and the one action', async () => {
    viewerRole();
    const tree = await render(<DeviceScreen self/>);
    expect(has(tree, 'Отключить этот телефон')).toBe(true);
    expect(['Название', 'Закрыть сеансы', 'Журнал этого устройства'].some(label => has(tree, label))).toBe(false);
    expect(texts(tree).join('|')).toContain('Только просмотр');
  });
  it('the phone was disconnected on the server without being told: the toast says the sentence of the spec', async () => {
    mockDisconnect.mockResolvedValue({ok: true, serverKnows: false});
    const tree = await render(<DeviceScreen self/>);
    await press(tree, 'Отключить этот телефон'); await press(tree, 'Отключить телефон');
    expect(mockToast.show).toHaveBeenCalledWith('Телефон отключён на этом устройстве; на сервере его можно отозвать в Устройствах', 'info');
  });
});

describe('C08 Журнал доступа', () => {
  it('a sentence per entry, by day, with who did it', async () => {
    const all = texts(await render(<AccessLogScreen/>)).join('|');
    mockResources['runtime.access.audit'] = overview().audit;
    const tree = await render(<AccessLogScreen/>);
    const joined = texts(tree).join('|');
    expect(all).toBeDefined();
    expect(joined).toContain('Сегодня');
    expect(joined).toContain('Устройство «Планшет» получило роль «Только просмотр»');
    expect(joined).toContain('Сделал: Pixel 8 (этот телефон)');
  });
  it('the filters, the device pill, «Показать ещё» that raises the limit', async () => {
    mockResources['runtime.access.audit'] = Array.from({length: 50}, (_, i) => ({id: 'e' + i, at: NOW - i * 60_000, actorDeviceId: 'dev-pixel-8', action: 'disconnected', targetKind: 'device', targetId: 'dev-mac', detail: {label: 'MacBook'}}));
    const tree = await render(<AccessLogScreen deviceId="dev-mac" deviceName="MacBook"/>);
    expect(has(tree, 'MacBook. Показать весь журнал')).toBe(true);
    expect(['Все', 'Устройства', 'Токены'].every(label => has(tree, label))).toBe(true);
    await press(tree, 'Токены');
    expect(texts(tree).join('|')).toContain('Пока пусто');
    await press(tree, 'Все');
    mockPaths = [];
    await press(tree, 'Показать ещё');
    expect(mockPaths.some(path => path.includes('"limit":100'))).toBe(true);
  });
  it('a role without devices cannot open it', async () => {
    viewerRole();
    expect(texts(await render(<AccessLogScreen/>))).toContain(NO_ACCESS_TITLE);
  });
});

describe('C09 Токены агентов', () => {
  const TOKENS = () => {mockResources['runtime.agentTokens.list'] = [
    {id: 't1', name: 'ci', scopes: ['runs:start', 'runs:read'], createdAt: NOW - 86_400_000, expiresAt: null, lastSeenAt: NOW - 3_600_000, revokedAt: null},
    {id: 't2', name: 'old', scopes: ['runs:start'], createdAt: NOW - 86_400_000 * 90, expiresAt: null, lastSeenAt: null, revokedAt: NOW - 86_400_000},
  ];};
  it('the list: rights, dates, the state in words; an owner sees «Создать токен»', async () => {
    TOKENS();
    const tree = await render(<TokensScreen/>);
    const all = texts(tree).join('|');
    expect(all).toContain('ci');
    expect(all).toContain('запуск · чтение запусков');
    expect(all).toContain('Отозван');
    expect(has(tree, 'Создать токен')).toBe(true);
    expect(all).not.toContain('на компьютере');
  });
  it('a role that only reads sees the list and no way to make or revoke', async () => {
    TOKENS(); customRole({chats: 'full', devices: 'read', settings: 'read'});
    const tree = await render(<TokensScreen/>);
    expect(has(tree, 'Создать токен')).toBe(false);
    expect(texts(tree).join('|')).toContain('Только просмотр');
    await press(tree, 'ci');
    expect(has(tree, 'Отозвать токен')).toBe(false);
  });
  it('a role without devices does not even ask the server', async () => {
    viewerRole();
    await render(<TokensScreen/>);
    expect(mockPaths.some(path => path.startsWith('runtime.agentTokens'))).toBe(false);
  });
  it('creating: name, default rights, a term, then the token once with a button that copies it', async () => {
    jest.useFakeTimers();
    mockRpc.mockResolvedValue({token: 'gat_secret123', id: 't9', name: 'ci2', scopes: [], createdAt: NOW, expiresAt: null, lastSeenAt: null, revokedAt: null});
    const tree = await render(<TokensScreen/>);
    await press(tree, 'Создать токен'); await settle();
    expect(texts(tree)).toContain('Новый токен');
    expect(labelled(tree, 'Создать токен')[0].props.disabled).toBe(true); // the sheet's button is first: the sheet sits inside the page, the page's own button after it
    await act(async () => {tree.root.findAll(node => typeof node.props.onChangeText === 'function' && node.props.placeholder === 'Например, ci')[0].props.onChangeText('ci2');});
    await act(async () => {labelled(tree, 'Создать токен')[0].props.onPress(); await Promise.resolve();});
    expect(mockRpc).toHaveBeenCalledWith('runtime.agentTokens.create', {name: 'ci2', scopes: ['runs:start', 'runs:read', 'tasks:read', 'chats:read', 'models:read'], ttlDays: 90});
    expect(texts(tree)).toContain('Токен создан');
    expect(texts(tree).join('|')).toContain('gat_secret123');
    expect(texts(tree).join('|')).toContain('Токен показывается один раз');
    await press(tree, 'Скопировать токен');
    expect(mockCopy).toHaveBeenCalledWith('gat_secret123');
  });
  it('a failed creation keeps the sheet and says why', async () => {
    jest.useFakeTimers();
    mockRpc.mockRejectedValue({code: 'NETWORK_UNCERTAIN'});
    const tree = await render(<TokensScreen/>);
    await press(tree, 'Создать токен'); await settle();
    await act(async () => {tree.root.findAll(node => typeof node.props.onChangeText === 'function' && node.props.placeholder === 'Например, ci')[0].props.onChangeText('x');});
    await act(async () => {labelled(tree, 'Создать токен')[0].props.onPress(); await Promise.resolve();});
    expect(texts(tree)).toContain('Новый токен');
    expect(texts(tree)).not.toContain('Токен создан');
  });
  it('revoking is a dialog with the word on the button; a revoked token has no such button', async () => {
    jest.useFakeTimers(); TOKENS();
    const tree = await render(<TokensScreen/>);
    await press(tree, 'old'); await settle();
    expect(has(tree, 'Отозвать токен')).toBe(false);
    await press(tree, 'ci'); await settle();
    await press(tree, 'Отозвать токен'); await settle();
    expect(texts(tree)).toContain('Отозвать токен «ci»?');
    expect(mockRpc).not.toHaveBeenCalled();
    const confirm = labelled(tree, 'Отозвать токен');
    await act(async () => {confirm[confirm.length - 1].props.onPress(); await Promise.resolve();});
    expect(mockRpc).toHaveBeenCalledWith('runtime.agentTokens.revoke', {tokenId: 't1'});
  });
  it('none: a state that explains what a token is', async () => {
    expect(texts(await render(<TokensScreen/>)).join('|')).toContain('Токенов нет');
  });
});

describe('pages do not ask what the role may not read', () => {
  it('the log, the Mac and the tokens stay silent without their area', async () => {
    customRole({chats: 'full', settings: 'full', devices: 'none', mac: 'none'});
    await render(<AccessLogScreen/>); await render(<MacScreen/>);
    expect(mockPaths.filter(path => /access|macExecutor|agentTokens/.test(path))).toEqual([]);
  });
});

describe('C49 Безопасность и доступ ИИ', () => {
  beforeEach(() => {mockResources['macExecutor.status'] = {available: true, connected: true, devices: [{deviceId: 'm', connected: true, mode: 'standing', scopes: [], deadlineAt: new Date(2030, 0, 1, 18, 40).getTime(), vaultPaused: false, activeGrants: 1, grants: []}]};});
  it('lock now, the Mac with its line, the assistant without unlocking with its state, this phone', async () => {
    const tree = await render(<SecurityScreen/>);
    const all = texts(tree).join('|');
    expect(all).toContain('Заблокировать сейчас');
    expect(all).toMatch(/Mac подключён/);
    expect(all).toContain('Ассистент без разблокировки');
    expect(all).toContain('Работает');
    expect(all).toContain('Этот телефон');
    expect(all).not.toContain('Автоблокировка');
    await press(tree, 'Заблокировать сейчас');
    expect(mockBridge.lock).toHaveBeenCalledTimes(1);
  });
  it('the switch writes the one native setting, inverted, and rolls back when it fails', async () => {
    const tree = await render(<SecurityScreen/>);
    const toggle = () => tree.root.findAll(node => node.props.accessibilityLabel === 'Ассистент без разблокировки' && typeof node.props.onValueChange === 'function')[0];
    await act(async () => {toggle().props.onValueChange(false); await Promise.resolve();});
    expect(mockWake.setSettings).toHaveBeenCalledWith({onlyUnlocked: true});
    mockWake.setSettings.mockRejectedValue({code: 'RPC_ERROR'});
    await act(async () => {toggle().props.onValueChange(false); await Promise.resolve(); await Promise.resolve();});
    expect(mockToast.show).toHaveBeenCalledWith(expect.any(String), 'error');
  });
  it('a key that is not here yet says it will be issued at the next sign-in; a server that cannot says so', async () => {
    mockLocked.status.mockResolvedValue({supported: true, enabled: true, provisioned: false, stale: false, available: false});
    expect(texts(await render(<SecurityScreen/>)).join('|')).toContain('Ключ обновится при следующем входе');
    mockLocked.status.mockResolvedValue({supported: false, enabled: true, provisioned: false, stale: false, available: false});
    expect(texts(await render(<SecurityScreen/>)).join('|')).toContain('Этот сервер не умеет');
  });
  it('turned off without a link: the revoke is promised for later', async () => {
    offline();
    mockWake.status.mockResolvedValue({onlyUnlocked: true});
    expect(texts(await render(<SecurityScreen/>)).join('|')).toContain('Отзовём на сервере при подключении');
  });
  it('a role without the Mac hides that row; a role without chats hides the assistant; this phone always stays', async () => {
    customRole({chats: 'none', mac: 'none'});
    const tree = await render(<SecurityScreen/>);
    expect(has(tree, 'Доступ ИИ к Mac')).toBe(false);
    expect(texts(tree).join('|')).not.toContain('Ассистент без разблокировки');
    expect(has(tree, 'Этот телефон')).toBe(true);
    expect(mockPaths.some(path => path.startsWith('macExecutor.status'))).toBe(false);
  });
  it('a phone without the native setting hides the assistant row', async () => {
    mockWake.available.mockReturnValue(false);
    expect(texts(await render(<SecurityScreen/>)).join('|')).not.toContain('Ассистент без разблокировки');
  });
});

describe('C50 Доступ ИИ к Mac', () => {
  const standing = {available: true, connected: true, devices: [{deviceId: 'm', connected: true, mode: 'standing', scopes: ['terminal', 'files.rw'], deadlineAt: Date.now() + 3_600_000, vaultPaused: false, activeGrants: 2, grants: []}]};
  const entries = [{id: '1', at: Date.now() - 600_000, kind: 'command', deviceId: 'm', op: 'terminal.spawn', summary: 'npm test (в ~/site)', result: 'success'}, {id: '2', at: Date.now() - 1_200_000, kind: 'command', deviceId: 'm', op: 'files.trash', summary: 'old.log', result: 'rejected'}];
  beforeEach(() => {mockResources['macExecutor.status'] = standing; mockResources['macExecutor.activity'] = {available: true, entries};});
  it('the state, the scopes in words, the log with the result as a word', async () => {
    const all = texts(await render(<MacScreen/>)).join('|');
    expect(all).toContain('Mac подключён · постоянный доступ');
    expect(all).toContain('Терминал');
    expect(all).toContain('Действует разрешений: 2');
    expect(all).toContain('Что делал ИИ на Mac');
    expect(all).toContain('Выполнено');
    expect(all).toContain('Отказано');
    expect(all).toContain('Включить доступ можно только на Mac');
  });
  it('«Остановить ИИ на Mac» stops at once, without a dialog, and says what happened', async () => {
    const tree = await render(<MacScreen/>);
    await press(tree, 'Остановить ИИ на Mac');
    expect(mockStop).toHaveBeenCalledTimes(1);
    expect(mockToast.show).toHaveBeenCalledWith('ИИ на Mac остановлен. Включить можно только на Mac', 'success');
    expect(texts(tree)).not.toContain('Остановить ИИ на Mac?');
  });
  it('nothing to stop: the button is off and the reason stands under it', async () => {
    mockResources['macExecutor.status'] = {available: true, connected: false, devices: []};
    const tree = await render(<MacScreen/>);
    expect(texts(tree)).toContain('Сейчас нечего останавливать');
    const button = tree.root.findAll(node => node.props.accessibilityLabel === 'Остановить ИИ на Mac' && typeof node.props.onPress === 'function')[0];
    expect(button.props.disabled || button.props.accessibilityState?.disabled).toBeTruthy();
  });
  it('without a link it cannot stop and says so', async () => {
    offline();
    expect(texts(await render(<MacScreen/>))).toContain('Без связи остановить нельзя');
  });
  it('a role that only reads has no stop button', async () => {
    customRole({chats: 'full', mac: 'read'});
    expect(has(await render(<MacScreen/>), 'Остановить ИИ на Mac')).toBe(false);
  });
  it('a role without the Mac gets the no-access state', async () => {
    viewerRole();
    expect(texts(await render(<MacScreen/>))).toContain(NO_ACCESS_TITLE);
  });
  it('a server that does not know the Mac says to update it; an empty log says what will be there', async () => {
    mockResources['macExecutor.status'] = {__error: {status: 404, code: 'HTTP_404'}};
    expect(texts(await render(<MacScreen/>)).join('|')).toContain('Сервер ещё не знает о доступе к Mac, обновите Gora на сервере');
    mockResources['macExecutor.status'] = standing; mockResources['macExecutor.activity'] = {available: true, entries: []};
    expect(texts(await render(<MacScreen/>)).join('|')).toContain('Пока ничего. Здесь будут команды');
  });
});

describe('C52 О Gora, C03 сведения для поддержки', () => {
  it('the version, the update row, the server row, the support row; no old rows', async () => {
    mockUpdate = {...mockUpdate, state: {...mockUpdate.state, state: 'available', available: {version: '2.0.0-beta.49', build: 49, size: 29_000_000, publishedAt: null, notesRu: [], notesEn: []}}};
    mockResources['updates.list'] = {channel: 'stable', serverVersion: '1.4.2', hasKey: true, releases: [{product: 'android-arm64', channel: 'stable', version: '1', build: 1, size: 1, isLatest: true}, {product: 'android-arm64', channel: 'stable', version: '2', build: 2, size: 1}, {product: 'android-arm64', channel: 'stable', version: '3', build: 3, size: 1}]};
    const all = texts(await render(<AboutScreen/>)).join('|');
    expect(all).toContain('Gora Mobile');
    expect(all).toContain('2.0.0-beta.48 · сборка 481');
    expect(all).toContain('Доступна 2.0.0-beta.49');
    expect(all).toContain('Канал: стабильный · 3 сборки');
    expect(all).toContain('Сведения для поддержки');
    expect(all).not.toContain('Номер сервера');
  });
  it('the update row without a check: «Установлена последняя версия», a failure, no link', async () => {
    expect(texts(await render(<AboutScreen/>)).join('|')).toContain('Установлена последняя версия');
    mockUpdate = {...mockUpdate, state: {...mockUpdate.state, state: 'idle'}, error: 'UPDATE_FAILED'};
    expect(texts(await render(<AboutScreen/>)).join('|')).toContain('Не удалось проверить');
    offline();
    mockUpdate = {...mockUpdate, state: {...mockUpdate.state, state: 'idle'}, error: null};
    expect(texts(await render(<AboutScreen/>)).join('|')).toContain('Не удалось проверить без связи');
  });
  it('a build that does not update itself hides the row; a role without settings hides the server row; a server without the catalog too', async () => {
    mockUpdatesAvailable = false;
    expect(has(await render(<AboutScreen/>), 'Обновления приложения')).toBe(false);
    mockUpdatesAvailable = true;
    viewerRole();
    expect(has(await render(<AboutScreen/>), 'Обновления на сервере')).toBe(false);
    act(() => {resetAccess();});
    mockResources['updates.list'] = {__error: {code: 'PROCEDURE_MISSING'}};
    expect(has(await render(<AboutScreen/>), 'Обновления на сервере')).toBe(false);
  });
  it('the support sheet: short ids, versions, the role; «Скопировать всё» copies a block of «ключ: значение»', async () => {
    mockResources['runtime.whoami'] = {protocolVersion: 2, role: {preset: 'owner'}};
    const tree = await render(<SupportSheet visible onClose={jest.fn()}/>);
    const all = texts(tree).join('|');
    expect(all).toContain('Номер сервера');
    expect(all).toContain('srv-1234');
    expect(all).toContain('Владелец');
    expect(all).toContain('1.4.2');
    expect(all).toContain('В копию не попадают ключи, токены и пароли.');
    await press(tree, 'Скопировать всё');
    const block = String(mockCopy.mock.calls[0][0]);
    expect(block).toContain('Номер сервера: srv-1234567890');
    expect(block).toContain('Версия приложения: 2.0.0-beta.48 · 481');
    expect(block.split('\n')).toHaveLength(8);
  });
  it('one value copies on a tap', async () => {
    const tree = await render(<SupportSheet visible onClose={jest.fn()}/>);
    await press(tree, 'Номер профиля');
    expect(mockCopy).toHaveBeenCalledWith('demo');
  });
});

describe('C54 Обновления на сервере', () => {
  const list = (channel = 'stable') => ({channel, serverVersion: '1.4.2', hasKey: true, releases: [
    {product: 'android-arm64', channel: 'stable', version: '2.0.0-beta.48', build: 48, size: 29_360_128, publishedAt: '2026-11-12T10:00:00.000Z', verified: true, isLatest: true, compatible: true},
    {product: 'android-arm64', channel: 'stable', version: '2.0.0-beta.46', build: 46, size: 29_000_000, verified: false, compatible: false},
    {product: 'desktop-mac-arm64', channel: 'stable', version: '0.9.4', build: 94, size: 99_000_000, verified: true}]});
  it('the builds by product with a word on each, the caption with the server version', async () => {
    mockResources['updates.list'] = list();
    const all = texts(await render(<ServerUpdatesScreen/>)).join('|');
    expect(all).toContain('Gora на сервере 1.4.2');
    expect(all).toContain('Телефон');
    expect(all).toContain('Компьютер');
    expect(all).toContain('2.0.0-beta.48 · 48');
    expect(all).toContain('Последняя');
    expect(all).toContain('Подпись не проверена');
    expect(all).toContain('Не подходит этому серверу');
  });
  it('the owner changes the channel; the others read it', async () => {
    mockResources['updates.list'] = list();
    const tree = await render(<ServerUpdatesScreen/>);
    await press(tree, 'Канал раздачи на сервере');
    await press(tree, 'Бета');
    expect(mockRpc).toHaveBeenCalledWith('updates.setChannel', {channel: 'beta'});
    customRole({chats: 'full', settings: 'read'});
    const other = await render(<ServerUpdatesScreen/>);
    expect(has(other, 'Канал раздачи на сервере')).toBe(false);
    expect(texts(other)).toContain('Канал раздачи меняет владелец');
  });
  it('no catalog: one sentence', async () => {
    mockResources['updates.list'] = {channel: 'stable', serverVersion: '1.4.2', hasKey: true, releases: []};
    expect(texts(await render(<ServerUpdatesScreen/>))).toContain('На сервере нет каталога сборок');
  });
});

describe('C53 Обновления приложения', () => {
  const offer = {version: '2.0.0-beta.49', build: 49, size: 29_360_128, publishedAt: null, notesRu: ['Новые страницы настроек'], notesEn: []};
  const set = (state: Record<string, unknown>) => {mockUpdate = {...mockUpdate, state: {...mockUpdate.state, ...state}};};
  it('up to date: one sentence and the check', async () => {
    const tree = await render(<UpdateScreen/>);
    expect(texts(tree)).toContain('Установлена последняя версия');
    expect(has(tree, 'Проверить обновления')).toBe(true);
    expect(has(tree, 'Скачать')).toBe(false);
    expect(has(tree, 'Позже')).toBe(false);
    expect(has(tree, 'Пропустить')).toBe(false);
  });
  it('a build on offer: the title with the size, what is new, one button «Скачать»', async () => {
    set({state: 'available', available: offer});
    const tree = await render(<UpdateScreen/>);
    const all = texts(tree).join('|');
    expect(all).toContain('Доступна версия 2.0.0-beta.49 · 28 МБ');
    expect(all).toContain('Что нового');
    expect(all).toContain('• Новые страницы настроек');
    await press(tree, 'Скачать');
    expect(mockUpdate.download).toHaveBeenCalledTimes(1);
  });
  it('the button follows the state: «Отменить» while it downloads, «Установить» when ready, «Устанавливаем…» while it installs', async () => {
    set({state: 'downloading', progress: .4, available: offer});
    expect(has(await render(<UpdateScreen/>), 'Отменить')).toBe(true);
    set({state: 'ready', available: offer});
    const ready = await render(<UpdateScreen/>);
    await press(ready, 'Установить');
    expect(mockUpdate.install).toHaveBeenCalledTimes(1);
    set({state: 'installing', available: offer});
    expect(has(await render(<UpdateScreen/>), 'Устанавливаем…')).toBe(true);
  });
  it('a build from a store says it updates there; a failure is a notice in words', async () => {
    set({state: 'unsupported'});
    expect(texts(await render(<UpdateScreen/>))).toContain('Этот вариант Gora обновляется через магазин');
    set({state: 'available', available: offer}); mockUpdate = {...mockUpdate, error: 'UPDATE_SIGNATURE_BAD'};
    expect(texts(await render(<UpdateScreen/>))).toContain('Подпись обновления не прошла проверку');
  });
  it('the channel of the app and the automatic download: the Wi-Fi switch waits for the first one', async () => {
    set({auto: false, wifiOnly: true});
    const tree = await render(<UpdateScreen/>);
    expect(texts(tree).join('|')).toContain('Бета выходит раньше и может быть нестабильной');
    const wifi = tree.root.findAll(node => node.props.accessibilityLabel === 'Только по Wi-Fi' && typeof node.props.onValueChange === 'function')[0];
    expect(wifi.props.disabled).toBe(true);
    const auto = tree.root.findAll(node => node.props.accessibilityLabel === 'Скачивать автоматически' && typeof node.props.onValueChange === 'function')[0];
    await act(async () => {auto.props.onValueChange(true);});
    expect(mockUpdate.setPrefs).toHaveBeenCalledWith({auto: true});
  });
});
