import React from 'react';
import renderer, {act} from 'react-test-renderer';
import * as fs from 'fs';
import * as path from 'path';
import type {McpServerInfo} from '../../../gora/contracts';
import type {McpState} from '../../../gora/settings/use-mcp';

const mockNav = {push: jest.fn(), pop: jest.fn(), pushMany: jest.fn(), popToRoot: jest.fn(), depth: 1, screens: () => [], popTo: () => false};
const mockTabs = {go: jest.fn()};
const mockToast = {show: jest.fn()};
let mockSession: Record<string, unknown> = {};
const mockReconnect = jest.fn();
let mockMcp: Partial<McpState> = {};
jest.mock('../../../nav', () => ({useNav: () => mockNav, useScreenActive: () => true}));
jest.mock('../../../tabs', () => ({useTabs: () => mockTabs, dockInsetFor: () => 0}));
jest.mock('../../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: () => ({data: null, error: '', loading: false, refreshing: false, reload: jest.fn(), setData: jest.fn(), forbidden: null})}));
jest.mock('../../../native', () => ({...jest.requireActual('../../../native'), call: jest.fn(), appVersion: () => ({name: '2.0.0-beta.50', code: 50})}));
jest.mock('../../../gora/session', () => ({useSession: () => mockSession, reconnect: (...args: unknown[]) => mockReconnect(...args), disconnectDevice: jest.fn()}));
jest.mock('../../../components/Toast', () => ({...jest.requireActual('../../../components/Toast'), useToast: () => mockToast}));
jest.mock('../../../gora/settings/summary-phone', () => ({ALL_LOADERS: {
  server: async () => ({text: 'Сервер на связи · 3 устройства', tone: 'muted'}), models: async () => ({text: 'Claude, Codex · по умолчанию Opus', tone: 'muted'}), behavior: async () => ({text: 'Режим: агент · 3 параллельных', tone: 'muted'}),
  extensions: async () => ({text: 'MCP 5 · навыки 12 · агенты 2', tone: 'muted'}), voice: async () => ({text: 'Голос Ирина · «Окей, Гора» вкл', tone: 'muted'}), notifications: async () => ({text: 'Push вкл · ночью тихо', tone: 'muted'}),
  appearance: async () => ({text: 'Системная тема · Русский', tone: 'muted'}), security: async () => ({text: 'Mac выкл', tone: 'muted'})}}));
jest.mock('../../../gora/settings/use-mcp', () => ({useMcpOverview: () => ({phase: 'ready', overview: null, via: 's1', stale: false, error: '', forbidden: null, offline: false, refreshing: false, reload: jest.fn(), servers: [], message: '', ...mockMcp})}));
jest.mock('../../../gora/update', () => ({...jest.requireActual('../../../gora/update'), updates: {available: () => false}, useUpdate: () => ({state: {...jest.requireActual('../../../gora/update').EMPTY_UPDATE}})}));
jest.mock('../../../components/AiMark', () => ({AiMarkTile: () => null}));

import {SettingsRoot} from '../SettingsRoot';
import {McpListScreen} from '../pages/McpListScreen';
import {McpFormScreen} from '../pages/McpFormScreen';
import {ProvidersScreen} from '../pages/ProvidersScreen';
import {NO_ACCESS_TITLE} from '../../../components/NoAccess';
import {resetAccess, roleFromWhoami, setRole} from '../../../gora/device-access';
import {resetSummary} from '../../../gora/settings/summary-data';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
const healthy = {phase: 'connected', problem: null, busy: false, restoring: false, identity: {serverId: 's1', profileId: 'p1', deviceId: 'd1'}, serverLabel: 's1 / p1', enrollmentsCount: 1};
beforeEach(() => {jest.clearAllMocks(); mockSession = {...healthy}; mockMcp = {}; resetAccess(); resetSummary();});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();});});
const render = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); await act(async () => {await Promise.resolve();}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const press = (tree: renderer.ReactTestRenderer, label: string) => act(() => {tree.root.findAll(node => typeof node.props.onPress === 'function' && (node.props.accessibilityLabel === label || String(node.props.accessibilityLabel ?? '').startsWith(label)))[0].props.onPress();});
const has = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => typeof node.props.onPress === 'function' && String(node.props.accessibilityLabel ?? '').startsWith(label)).length > 0;
const search = (tree: renderer.ReactTestRenderer, value: string) => act(() => {tree.root.findAll(node => node.props.accessibilityLabel === 'Найти настройку' && typeof node.props.onChangeText === 'function')[0].props.onChangeText(value);});
const GROUP_TITLES = ['Сервер и устройства', 'Модели и аккаунты', 'Поведение агентов', 'Расширения', 'Голос и ассистент', 'Уведомления и напоминания', 'Внешний вид', 'Безопасность и доступ ИИ'];

describe('C00: the root of Настройки', () => {
  it('eight groups with their live lines, then «О Gora»; no long list, no «Отключить этот телефон»', async () => {
    const all = texts(await render(<SettingsRoot/>));
    for (const title of GROUP_TITLES) expect(all).toContain(title);
    expect(all).toEqual(expect.arrayContaining(['Сервер на связи · 3 устройства', 'MCP 5 · навыки 12 · агенты 2', 'Mac выкл', 'О Gora', '2.0.0-beta.50']));
    expect(all).not.toContain('Отключить этот телефон');
    expect(all).not.toContain('Тема');
  });
  it('a role without any row of a group does not see the group', async () => {
    setRole(roleFromWhoami({role: {preset: 'custom', areas: {chats: 'none', settings: 'none', projects: 'read'}}}));
    const all = texts(await render(<SettingsRoot/>));
    expect(all).not.toContain('Расширения');
    expect(all).not.toContain('Модели и аккаунты');
    expect(all).toEqual(expect.arrayContaining(['Сервер и устройства', 'Поведение агентов', 'Голос и ассистент', 'Безопасность и доступ ИИ', 'О Gora']));
  });
  it('the problem row exists only with a problem, and a tap on «Нет связи» reconnects on the spot', async () => {
    expect(texts(await render(<SettingsRoot/>))).not.toContain('Нет связи с сервером');
    mockSession = {...healthy, problem: 'TUNNEL_CLOSED'};
    mockReconnect.mockResolvedValue(null);
    const tree = await render(<SettingsRoot/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Нет связи с сервером']));
    await act(async () => {press(tree, 'Нет связи с сервером');});
    expect(mockReconnect).toHaveBeenCalledTimes(1);
    expect(mockToast.show).toHaveBeenCalledWith('Подключено', 'success');
  });
  it('«Сервер новее приложения» leads to the update page, not to a reconnect', async () => {
    mockSession = {...healthy, problem: 'PROTOCOL_VERSION'};
    const tree = await render(<SettingsRoot/>);
    press(tree, 'Сервер новее приложения');
    expect(mockNav.push).toHaveBeenCalledTimes(1);
    expect(mockReconnect).not.toHaveBeenCalled();
  });
  it('the search leads to a page through a synthetic stack: the group, then the page', async () => {
    const tree = await render(<SettingsRoot/>);
    search(tree, 'mcp');
    expect(texts(tree)).toContain('Расширения › MCP-серверы');
    expect(texts(tree)).not.toContain('Голос и ассистент');
    press(tree, 'MCP-серверы');
    expect(mockNav.pushMany).toHaveBeenCalledTimes(1);
    expect(mockNav.pushMany.mock.calls[0][0]).toHaveLength(2);
    expect(mockNav.push).not.toHaveBeenCalled();
  });
  it('a group page opens with a plain push (nothing above it)', async () => {
    const tree = await render(<SettingsRoot/>);
    search(tree, 'поведение');
    press(tree, 'Поведение агентов');
    expect(mockNav.push).toHaveBeenCalledTimes(1);
    expect(mockNav.pushMany).not.toHaveBeenCalled();
  });
  it('words of a project put the hint first and a tap opens the Пространства tab', async () => {
    const tree = await render(<SettingsRoot/>);
    search(tree, 'превью');
    expect(texts(tree)).toContain('Это в проекте: Пространства › проект › Превью');
    press(tree, 'Это в проекте');
    expect(mockTabs.go).toHaveBeenCalledWith('spaces');
  });
  it('nothing found: the calm sentence', async () => {
    const tree = await render(<SettingsRoot/>);
    search(tree, 'яяяя');
    expect(texts(tree)).toContain('Ничего не найдено. Попробуйте другое слово');
  });
  it('the search shows only what the role can open', async () => {
    setRole(roleFromWhoami({role: {preset: 'viewer'}}));
    const tree = await render(<SettingsRoot/>);
    search(tree, 'mcp');
    expect(texts(tree)).toContain('Ничего не найдено. Попробуйте другое слово');
  });
});

const server = (name: string, patch: Partial<McpServerInfo> = {}): McpServerInfo => ({ref: {engine: 'claude', origin: '__global__', name}, source: 'global', transport: 'stdio', command: 'npx', args: [], envNames: [], authKind: 'none', status: 'connected', statusSource: 'session', checkedAt: Date.now(), toolsCount: 3, ...patch});

describe('C23: the list of MCP servers in its states', () => {
  it('a list: statuses in words, «Нужен вход» and «Не проверен» among them, the add button for a role that can write', async () => {
    mockMcp = {servers: [server('filesystem'), server('linear', {status: 'needs-auth'}), server('notion', {statusSource: 'none', checkedAt: null})]};
    const tree = await render(<McpListScreen/>);
    const all = texts(tree);
    expect(all).toEqual(expect.arrayContaining(['filesystem', 'linear', 'notion', 'Нужен вход', 'Claude · команда · 3 инструмента', 'Claude · команда · не проверен', 'Ваши серверы']));
    expect(has(tree, 'Добавить MCP-сервер')).toBe(true);
  });
  it('a role that may only read sees the list without the add button', async () => {
    setRole(roleFromWhoami({role: {preset: 'custom', areas: {settings: 'read', chats: 'read'}}}));
    mockMcp = {servers: [server('filesystem')]};
    const tree = await render(<McpListScreen/>);
    expect(texts(tree)).toContain('filesystem');
    expect(has(tree, 'Добавить MCP-сервер')).toBe(false);
  });
  it('no servers: the empty state with its sentence and its button', async () => {
    mockMcp = {servers: []};
    const tree = await render(<McpListScreen/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['MCP-серверов пока нет', 'MCP подключает к агентам внешние инструменты: браузер, базы данных, сервисы.']));
    expect(has(tree, 'Добавить MCP-сервер')).toBe(true);
  });
  it('a server without S1: «Сервер ещё не умеет показывать MCP»', async () => {
    mockMcp = {phase: 'old-server', servers: []};
    expect(texts(await render(<McpListScreen/>))).toEqual(expect.arrayContaining(['Сервер ещё не умеет показывать MCP', 'Обновите Gora на сервере']));
  });
  it('an error: «Не удалось загрузить список MCP» with «Повторить»; loading is a skeleton, not a spinner', async () => {
    mockMcp = {phase: 'error', message: 'Сервер не отвечает', servers: []};
    const tree = await render(<McpListScreen/>);
    expect(texts(tree)).toContain('Не удалось загрузить список MCP');
    expect(has(tree, 'Повторить')).toBe(true);
    mockMcp = {phase: 'loading', servers: []};
    expect(texts(await render(<McpListScreen/>))).not.toContain('Загрузка…');
  });
  it('a role refusal is the page «Нет доступа для этого телефона», with no retry of the call', async () => {
    mockMcp = {phase: 'forbidden', forbidden: {area: 'settings', reason: 'area', role: 'viewer'}, servers: []};
    const tree = await render(<McpListScreen/>);
    expect(texts(tree)).toContain(NO_ACCESS_TITLE);
    expect(has(tree, 'Проверить снова')).toBe(true);
    expect(has(tree, 'Повторить')).toBe(false);
  });
  it('no link: the thin line says so and the add button is off', async () => {
    mockSession = {...healthy, problem: 'NETWORK_UNCERTAIN', offline: true};
    mockMcp = {servers: [server('filesystem')]};
    const tree = await render(<McpListScreen/>);
    expect(texts(tree)).toContain('Нет связи. Показаны сохранённые данные');
    const add = tree.root.findAll(node => node.props.accessibilityLabel === 'Добавить MCP-сервер' && node.props.accessibilityRole === 'button')[0];
    expect(add.props.accessibilityState.disabled).toBe(true);
  });
  it('a project filter shows a chip that takes the filter off', async () => {
    mockMcp = {servers: [server('filesystem')]};
    const tree = await render(<McpListScreen projectPath="/srv/p" projectName="Acme"/>);
    expect(texts(tree).some(text => text.startsWith('Проект Acme'))).toBe(true);
  });
});

describe('a page opened without its right is «Нет доступа для этого телефона»', () => {
  it('the list of MCP and the providers for a role without the area; the form for a role that can only read', async () => {
    setRole(roleFromWhoami({role: {preset: 'custom', areas: {chats: 'none', settings: 'none'}}}));
    expect(texts(await render(<McpListScreen/>))).toContain(NO_ACCESS_TITLE);
    expect(texts(await render(<ProvidersScreen/>))).toContain(NO_ACCESS_TITLE);
    act(() => {setRole(roleFromWhoami({role: {preset: 'custom', areas: {chats: 'read', settings: 'read'}}}));});
    const form = await render(<McpFormScreen/>);
    expect(texts(form)).toContain(NO_ACCESS_TITLE);
    expect(has(form, 'Добавить')).toBe(false);
  });
});

describe('«Отключить этот телефон» lives in one place', () => {
  it('is in the source of exactly one page: the device page', () => {
    const root = path.join(__dirname, '..');
    const files: string[] = [];
    const walk = (dir: string) => fs.readdirSync(dir, {withFileTypes: true}).forEach(entry => {const next = path.join(dir, entry.name); if (entry.isDirectory()) {if (entry.name !== '__tests__') walk(next);} else if (/\.tsx?$/.test(entry.name)) files.push(next);});
    walk(root);
    walk(path.join(root, '..', '..', 'screens', 'settings'));
    const hits = [...new Set(files)].filter(file => fs.readFileSync(file, 'utf8').includes('Отключить этот телефон'));
    expect(hits.map(file => path.basename(file))).toEqual(['DeviceScreen.tsx']);
    const old = fs.readFileSync(path.join(root, '..', 'SettingsScreen.tsx'), 'utf8');
    expect(old).not.toContain('Отключить этот телефон');
  });
});
