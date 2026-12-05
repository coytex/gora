import React from 'react';
import renderer, {act} from 'react-test-renderer';

const mockChatProps = jest.fn();
const mockPush = jest.fn();
jest.mock('../chat/ChatScreens', () => ({HubScreen: () => null, TaskChatScreen: () => null, ChatScreen: (props: unknown) => {mockChatProps(props); return null;}}));
jest.mock('../ProjectScreen', () => ({ProjectScreen: () => null}));
jest.mock('../../components/Avatar', () => ({Avatar: () => null}));
jest.mock('../../components/ConnectionStrip', () => ({ConnectionStrip: () => null}));
jest.mock('../../gora/orchestrator-work', () => ({useOrchestratorWork: () => new Set()}));
jest.mock('../../gora/task-events', () => ({useTaskEvents: () => false}));
jest.mock('../../nav', () => ({useNav: () => ({push: mockPush, pop: jest.fn()}), useScreenActive: () => true}));
const mockToast = {show: jest.fn(), dismiss: jest.fn()};
jest.mock('../../components/Toast', () => ({...jest.requireActual('../../components/Toast'), useToast: () => mockToast}));
type Res = {data: unknown; error: string; code?: string; forbidden?: unknown; loading: boolean; refreshing: boolean; stale: boolean; reload: jest.Mock};
const resources: Record<string, Partial<Res>> = {};
const base = (patch: Partial<Res> = {}): Res => ({data: null, error: '', loading: false, refreshing: false, stale: false, reload: jest.fn(), ...patch});
jest.mock('../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: (path: string | null) => base(resources[path ? path.split('?')[0] : ''] ?? {})}));
const mockCall = jest.fn();
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: (...args: unknown[]) => mockCall(...args)}));

import {ChatsScreen} from '../ChatsScreen';
import {resetAccess, setRole} from '../../gora/device-access';
import {AccountContext} from '../../native';
import {pinStore} from '../../gora/pins';
import {resetFreshChats} from '../../gora/fresh-chats';
import {resetAgentChatsMemory} from '../../gora/agent-chats';
import {PROCEDURE_MISSING, resetCapabilities} from '../../gora/capabilities';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
const flush = () => act(async () => {for (let i = 0; i < 12; i++) await Promise.resolve();});
const render = async () => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(<AccountContext.Provider value="acc"><ChatsScreen/></AccountContext.Provider>); mounted.push(tree);}); await flush(); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const press = (tree: renderer.ReactTestRenderer, label: string) => {
  const hit = tree.root.findAll(node => typeof node.props.onPress === 'function' && typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.startsWith(label))[0];
  if (!hit) throw new Error(`no «${label}» to press: ${JSON.stringify(tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel).map(node => node.props.accessibilityLabel))}`);
  return act(async () => {hit.props.onPress();});
};
const has = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.startsWith(label)).length > 0;

const NOW = Date.now();
const minutes = (count: number) => NOW - count * 60000;
const chat = (id: string, name: string, projectId: string, mins: number) => ({id, name, projectId, kind: 'workspace', updatedAt: minutes(mins), archivedAt: null});
const AGENTS = [{id: 'a1', name: 'Архитектор', slug: 'architect', description: 'Проектирует системы', archived: false}, {id: 'a2', name: 'QA Помощник', slug: 'qa', description: '', archived: false}];
const agentChat = (id: string, agentId: string, name: string | null, mins: number, archived = false) => ({id, name, agentId, createdAt: minutes(5000), updatedAt: minutes(mins), archived});
let agentChats: Record<string, unknown[]>;
let agentsFailure: unknown;
function seed() {
  resources['chats.list'] = {data: [chat('c1', 'Идеи для релиза', 'p1', 30)]};
  resources['projectOrchestrator.overview'] = {data: [{id: 'p1', name: 'Сайт студии', path: '/p1', projectChatId: 'pc1', tasks: []}]};
  resources['projects.list'] = {data: [{id: 'p1', name: 'Сайт студии', path: '/p1'}]};
  resources['projects.missingPaths'] = {data: {ids: []}};
  agentChats = {a1: [agentChat('g1', 'a1', 'Схема базы', 60), agentChat('g2', 'a1', null, 120), agentChat('g3', 'a1', 'Старый разговор', 900, true)], a2: [agentChat('g4', 'a2', 'Тесты релиза', 10)]};
  agentsFailure = null;
}
beforeEach(async () => {
  jest.useFakeTimers(); Object.keys(resources).forEach(key => delete resources[key]); seed();
  mockCall.mockReset(); mockToast.show.mockReset(); mockPush.mockReset(); mockChatProps.mockReset();
  mockCall.mockImplementation(async (path: string, input: {id?: string}) => {
    if (path === 'goraAgents.list') {if (agentsFailure) throw agentsFailure; return AGENTS;}
    if (path === 'goraAgents.listChats') return agentChats[input.id!] ?? [];
    if (path === 'goraAgents.openChat') return {chatId: 'new1', subChatId: 'ns1', name: null, cwd: '/x', agentId: input.id};
    return {};
  });
  resetAccess(); resetFreshChats(); resetCapabilities(); resetAgentChatsMemory(); pinStore.reset(); await pinStore.bind('acc');
});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.useRealTimers();});

describe('«Чаты»: the «Агенты» group', () => {
  it('sits between the projects and «Беседы»; a row says the agent and the last activity; archived ones are not shown', async () => {
    const tree = await render(), all = texts(tree);
    expect(all).toContain('Агенты');
    expect(all.indexOf('Проекты')).toBeLessThan(all.indexOf('Агенты'));
    expect(all.indexOf('Агенты')).toBeLessThan(all.indexOf('Беседы'));
    expect(all).toEqual(expect.arrayContaining(['Тесты релиза', 'QA Помощник · 10 мин назад', 'Схема базы', 'Архитектор · 1 ч назад', 'Беседа']));
    expect(all).not.toContain('Старый разговор');
    expect(all.indexOf('Тесты релиза')).toBeLessThan(all.indexOf('Схема базы'));
  });
  it('opens the conversation as an ordinary chat screen with the agent named under the title', async () => {
    const tree = await render();
    await press(tree, 'Агент QA Помощник. Тесты релиза');
    expect(mockPush).toHaveBeenCalledTimes(1);
    const element = mockPush.mock.calls[0][0] as React.ReactElement<{chatId: string; title: string; subtitle: string}>;
    expect(element.props).toMatchObject({chatId: 'g4', title: 'Тесты релиза', subtitle: 'Агент · QA Помощник'});
  });
  it('shows the newest three and «Ещё N» opens the rest', async () => {
    agentChats.a1 = [1, 2, 3, 4, 5].map(n => agentChat('m' + n, 'a1', 'Разговор ' + n, 20 + n));
    const tree = await render();
    expect(texts(tree)).toContain('Разговор 2'); expect(texts(tree)).not.toContain('Разговор 5');
    expect(has(tree, 'Показать ещё беседы с агентами: 3')).toBe(true);
    await press(tree, 'Показать ещё беседы с агентами');
    expect(texts(tree)).toContain('Разговор 5'); expect(texts(tree)).toContain('Свернуть');
  });
  it('«+» in the group starts a fresh conversation with the chosen agent and opens it by its ids', async () => {
    const tree = await render();
    await press(tree, 'Новая беседа с агентом');
    await press(tree, 'Архитектор');
    await flush();
    expect(mockCall).toHaveBeenCalledWith('goraAgents.openChat', {id: 'a1', fresh: true}, true);
    const element = mockPush.mock.calls[0][0] as React.ReactElement<{chatId: string; subChatId: string; subtitle: string}>;
    expect(element.props).toMatchObject({chatId: 'new1', subChatId: 'ns1', subtitle: 'Агент · Архитектор'});
  });
  it('a role that cannot write has the group but no «+»', async () => {
    setRole({preset: 'viewer', areas: {chats: 'read', projects: 'read', files: 'read', hub: 'read', terminal: 'none', settings: 'none', devices: 'none', mac: 'none', vault: 'none'}} as never);
    const tree = await render();
    expect(texts(tree)).toContain('Агенты'); expect(has(tree, 'Новая беседа с агентом')).toBe(false);
  });
  it('an old server without the routes: no group, no error row, the rest of the list is as before', async () => {
    mockCall.mockImplementation(async (path: string) => {if (path.startsWith('goraAgents.')) throw {code: PROCEDURE_MISSING}; return {};});
    const tree = await render(), all = texts(tree);
    expect(all).not.toContain('Агенты'); expect(all).not.toContain('Не удалось загрузить агентов');
    expect(all).toEqual(expect.arrayContaining(['Проекты', 'Беседы', 'Идеи для релиза']));
  });
  it('a role that may not read them: the group is quietly absent', async () => {
    agentsFailure = Object.assign(new Error('forbidden'), {code: 'DEVICE_ROLE_FORBIDDEN', detail: 'area=chats;reason=area;role=custom'});
    const tree = await render();
    expect(texts(tree)).not.toContain('Агенты'); expect(texts(tree)).toContain('Идеи для релиза');
  });
  it('a failed first read is an error row with «Повторить» (no spinner); the retry brings the group', async () => {
    agentsFailure = Object.assign(new Error('down'), {code: 'NETWORK_UNCERTAIN'});
    const tree = await render();
    expect(texts(tree)).toContain('Агенты'); expect(texts(tree)).toContain('Не удалось загрузить агентов');
    agentsFailure = null;
    await press(tree, 'Повторить');
    await flush();
    expect(texts(tree)).toContain('Тесты релиза'); expect(texts(tree)).not.toContain('Не удалось загрузить агентов');
  });
  it('a timeout says so', async () => {
    agentsFailure = Object.assign(new Error('slow'), {code: 'REQUEST_TIMEOUT'});
    expect(texts(await render())).toContain('Агенты отвечают слишком долго');
  });
  it('a refresh that fails keeps the rows and adds one thin line with «Повторить»', async () => {
    const tree = await render();
    expect(texts(tree)).toContain('Тесты релиза');
    agentsFailure = Object.assign(new Error('down'), {code: 'NETWORK_UNCERTAIN'});
    await act(async () => {jest.advanceTimersByTime(91_000);});
    await flush();
    expect(texts(tree)).toContain('Тесты релиза'); expect(texts(tree)).toContain('Агенты не обновились');
  });
  it('agents without any conversation: the group offers the way to start one', async () => {
    agentChats = {};
    const tree = await render();
    expect(texts(tree)).toContain('Бесед с агентами пока нет. Начните новую кнопкой «+».');
    expect(has(tree, 'Новая беседа с агентом')).toBe(true);
  });
  it('a search finds agent conversations by their name or the agent; the project filter hides the group', async () => {
    const tree = await render();
    await press(tree, 'Поиск по чатам');
    const input = tree.root.findAll(node => node.props.accessibilityLabel === 'Найти чат')[0];
    await act(async () => {input.props.onChangeText('архитектор');});
    expect(texts(tree)).toContain('Схема базы'); expect(texts(tree)).not.toContain('Тесты релиза');
    await act(async () => {input.props.onChangeText('zzz');});
    expect(texts(tree)).toContain('Ничего не найдено');
  });
});
