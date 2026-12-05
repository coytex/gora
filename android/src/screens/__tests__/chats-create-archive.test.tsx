import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {TextInput} from 'react-native';

jest.mock('../chat/ChatScreens', () => ({HubScreen: () => null, ChatScreen: () => null, TaskChatScreen: () => null}));
jest.mock('../../gora/orchestrator-work', () => ({useOrchestratorWork: () => new Set()}));
const mockToast = {show: jest.fn(), dismiss: jest.fn()};
jest.mock('../../components/Toast', () => ({...jest.requireActual('../../components/Toast'), useToast: () => mockToast}));
type Res = {data: unknown; error: string; code?: string; forbidden?: unknown; loading: boolean; refreshing: boolean; stale: boolean; reload: jest.Mock};
const resources: Record<string, Partial<Res>> = {};
jest.mock('../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: (path: string | null) => ({data: null, error: '', loading: false, refreshing: false, stale: false, reload: jest.fn(), ...(resources[path ? path.split('?')[0] : ''] ?? {})})}));
const mockCall = jest.fn();
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: (...args: unknown[]) => mockCall(...args)}));

import {ArchiveScreen} from '../chats/ArchiveScreen';
import {CreateSheet, resetCreateMemory} from '../chats/CreateSheet';
import {resetAccess, setRole} from '../../gora/device-access';
import {resetCapabilities, PROCEDURE_MISSING} from '../../gora/capabilities';
import {isFreshEmpty, resetFreshChats} from '../../gora/fresh-chats';
import {DELETE_MISSING} from '../../gora/chat-actions';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
const flush = () => act(async () => {await Promise.resolve(); await Promise.resolve(); await Promise.resolve();});
const mount = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); await flush(); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const find = (tree: renderer.ReactTestRenderer, label: string, event: 'onPress' | 'onLongPress' = 'onPress') => tree.root.findAll(node => typeof node.props[event] === 'function' && typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.startsWith(label))[0];
const press = async (tree: renderer.ReactTestRenderer, label: string, event: 'onPress' | 'onLongPress' = 'onPress') => {
  const hit = find(tree, label, event);
  if (!hit) throw new Error(`no «${label}» to ${event}: ${JSON.stringify(tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel).map(node => node.props.accessibilityLabel))}`);
  await act(async () => {hit.props[event]();}); await flush();
};
const has = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.startsWith(label)).length > 0;
const viewer = {preset: 'viewer', areas: {chats: 'read', projects: 'read', files: 'read', hub: 'read', terminal: 'none', settings: 'none', devices: 'none', mac: 'none', vault: 'none'}} as never;

const NOW = Date.now(), DAY = 86400000;
const archived = (id: string, name: string, days: number, projectId = 'p1', kind = 'workspace') => ({id, name, projectId, kind, updatedAt: NOW - 30 * DAY, archivedAt: NOW - days * DAY});
beforeEach(() => {
  jest.useFakeTimers(); Object.keys(resources).forEach(key => delete resources[key]);
  mockCall.mockReset(); mockCall.mockResolvedValue({}); mockToast.show.mockReset();
  resetAccess(); resetCapabilities(); resetFreshChats(); resetCreateMemory();
  resources['chats.listArchived'] = {data: [archived('a1', 'Старый план', 2), archived('a2', 'Идеи', 4, 'p2'), archived('t1', 'Задача агента', 1, 'p1', 'task')]};
  resources['projectOrchestrator.overview'] = {data: []};
  resources['projects.list'] = {data: [{id: 'p1', name: 'Сайт студии', path: '/p1'}, {id: 'p2', name: 'Бюджет', path: '/p2'}]};
});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.useRealTimers();});

describe('«Архив бесед»', () => {
  it('lists conversations only (never tasks) with «В архиве с … · Проект», no «Выбрать» button', async () => {
    const tree = await mount(<ArchiveScreen/>), all = texts(tree);
    expect(all).toEqual(expect.arrayContaining(['Архив бесед', 'Старый план', 'Идеи']));
    expect(all).not.toContain('Задача агента');
    expect(all.some(text => /^В архиве с .+ · Сайт студии$/.test(text))).toBe(true);
    expect(has(tree, 'Выбрать')).toBe(false);
  });
  it('empty: «Архив пуст»; error: «Не удалось загрузить архив» with «Повторить»; offline: «Нет связи»; refused: no access', async () => {
    resources['chats.listArchived'] = {data: []};
    expect(texts(await mount(<ArchiveScreen/>))).toContain('Архив пуст');
    resources['chats.listArchived'] = {data: null, error: 'x'};
    let tree = await mount(<ArchiveScreen/>);
    expect(texts(tree)).toContain('Не удалось загрузить архив'); expect(has(tree, 'Повторить')).toBe(true);
    resources['chats.listArchived'] = {data: null, error: 'x', code: 'NETWORK_UNCERTAIN'};
    tree = await mount(<ArchiveScreen/>);
    expect(texts(tree)).toContain('Нет связи');
    resources['chats.listArchived'] = {data: null, forbidden: {area: 'chats', reason: 'area', role: 'x'}};
    tree = await mount(<ArchiveScreen/>);
    expect(texts(tree)).toContain('Нет доступа для этого телефона');
  });
  it('the search shows with more than seven conversations', async () => {
    resources['chats.listArchived'] = {data: Array.from({length: 8}, (_, index) => archived('x' + index, 'Беседа ' + index, index + 1))};
    expect(has(await mount(<ArchiveScreen/>), 'Найти по названию')).toBe(true);
    act(() => {while (mounted.length) mounted.pop()!.unmount();});
    resources['chats.listArchived'] = {data: [archived('x1', 'Одна', 1), archived('x2', 'Две', 2)]};
    expect(has(await mount(<ArchiveScreen/>), 'Найти по названию')).toBe(false);
  });
  it('a long press starts the selection; «Восстановить» works at once with an «Отменить» toast that archives again', async () => {
    const tree = await mount(<ArchiveScreen/>);
    await press(tree, 'Старый план', 'onLongPress'); await press(tree, 'Идеи');
    expect(has(tree, 'Выбрано 2')).toBe(true);
    await press(tree, 'Восстановить');
    expect(mockCall).toHaveBeenCalledWith('chats.restore', {id: 'a1'}, true); expect(mockCall).toHaveBeenCalledWith('chats.restore', {id: 'a2'}, true);
    const [text, , action] = mockToast.show.mock.calls.at(-1)!;
    expect(text).toBe('Восстановлено: 2 беседы'); expect(action.label).toBe('Отменить');
    mockCall.mockClear();
    await act(async () => {action.onPress();}); await flush();
    expect(mockCall).toHaveBeenCalledWith('chats.archiveBatch', {chatIds: ['a1', 'a2']}, true);
  });
  it('«Удалить навсегда» asks first with the verb on the button, then deletes (files kept)', async () => {
    const tree = await mount(<ArchiveScreen/>);
    await press(tree, 'Старый план', 'onLongPress'); await press(tree, 'Идеи');
    await press(tree, 'Удалить навсегда');
    expect(mockCall).not.toHaveBeenCalled();
    act(() => {jest.advanceTimersByTime(400);});
    const all = texts(tree);
    expect(all).toContain('Удалить 2 беседы навсегда?'); expect(all).toContain('Сообщения и вложения не вернуть.');
    const confirm = tree.root.findAll(node => node.props.accessibilityLabel === 'Удалить навсегда' && typeof node.props.onPress === 'function' && node.props.accessibilityRole === 'button');
    await act(async () => {confirm[confirm.length - 1].props.onPress();}); await flush();
    expect(mockCall).toHaveBeenCalledWith('chats.delete', {id: 'a1', deleteFiles: false}, true);
    expect(mockToast.show.mock.calls.at(-1)![0]).toBe('Удалено: 2 беседы');
  });
  it('a server that cannot delete says so and the conversations stay selected', async () => {
    mockCall.mockImplementation(async () => {throw Object.assign(new Error('x'), {code: PROCEDURE_MISSING});});
    const tree = await mount(<ArchiveScreen/>);
    await press(tree, 'Идеи', 'onLongPress'); await press(tree, 'Удалить навсегда');
    act(() => {jest.advanceTimersByTime(400);});
    const confirm = tree.root.findAll(node => node.props.accessibilityLabel === 'Удалить навсегда' && typeof node.props.onPress === 'function' && node.props.accessibilityRole === 'button');
    await act(async () => {confirm[confirm.length - 1].props.onPress();}); await flush();
    expect(mockToast.show.mock.calls.at(-1)![0]).toBe(DELETE_MISSING);
    expect(has(tree, 'Выбрано 1')).toBe(true);
  });
  it('a phone that only reads opens an archived conversation but cannot start the selection', async () => {
    setRole(viewer);
    const tree = await mount(<ArchiveScreen/>);
    await press(tree, 'Старый план', 'onLongPress');
    expect(has(tree, 'Выбрано')).toBe(false);
  });
});

describe('«Создать»', () => {
  const projects = [{id: 'p1', name: 'Сайт студии', path: '/p1'}, {id: 'p2', name: 'Бюджет', path: '/p2'}];
  const sheet = (patch: Partial<React.ComponentProps<typeof CreateSheet>> = {}) => <CreateSheet visible start="chat" onClose={jest.fn()} projects={projects} defaultProjectId="p2" offline={false} onConversation={jest.fn()} onProject={jest.fn()} {...patch}/>;
  const git = {current: 'main', defaultBranch: 'main', local: [{branch: 'main', lastCommitDate: 2}, {branch: 'feature/x', lastCommitDate: 9}], remote: ['main'], checkedOutBranches: {}};
  const notGit = {current: '', defaultBranch: 'main', local: [], remote: [], checkedOutBranches: {}};
  beforeEach(() => {
    mockCall.mockImplementation(async (path: string, input: {worktreePath?: string}) => path === 'changes.getBranches' ? (input.worktreePath === '/p1' ? git : notGit) : path === 'chats.create' ? {id: 'new1'} : {});
  });
  it('one sheet with «Беседа | Проект»; the conversation form starts on the default project, a button «Создать» with a word', async () => {
    const tree = await mount(sheet()), all = texts(tree);
    expect(all).toEqual(expect.arrayContaining(['Создать', 'Беседа', 'Проект', 'Где сохранить']));
    expect(has(tree, 'Создать')).toBe(true);
    expect(tree.root.findAll(node => node.props.accessibilityState?.selected === true && node.props.accessibilityLabel === 'Бюджет').length).toBeGreaterThan(0);
  });
  it('the conversation is created in agent mode in the project folder; the sheet closes and the chat opens', async () => {
    const onClose = jest.fn(), onConversation = jest.fn(), tree = await mount(sheet({onClose, onConversation}));
    await press(tree, 'Создать');
    expect(mockCall).toHaveBeenCalledWith('chats.create', {projectId: 'p2', name: 'Новая беседа', mode: 'agent', useWorktree: false}, true);
    expect(onClose).toHaveBeenCalled(); expect(onConversation).toHaveBeenCalledWith('new1');
    expect(isFreshEmpty('new1')).toBe(true);
  });
  it('a git project shows «Основа: main»; another branch makes a copy on it (useWorktree, baseBranch)', async () => {
    const tree = await mount(sheet({defaultProjectId: 'p1'}));
    expect(has(tree, 'Основа: main')).toBe(true);
    await press(tree, 'Основа: main');
    await press(tree, 'feature/x');
    expect(has(tree, 'Основа: feature/x')).toBe(true);
    await press(tree, 'Создать');
    expect(mockCall).toHaveBeenCalledWith('chats.create', {projectId: 'p1', name: 'Новая беседа', mode: 'agent', useWorktree: true, baseBranch: 'feature/x', branchType: 'local'}, true);
  });
  it('a folder that is not a repository has no branch row', async () => {
    const tree = await mount(sheet({defaultProjectId: 'p2'}));
    expect(has(tree, 'Основа:')).toBe(false); expect(texts(tree)).not.toContain('Git-ветка');
  });
  it('branches that cannot be loaded say so inside the section and the rest stays usable', async () => {
    mockCall.mockImplementation(async (path: string) => {if (path === 'changes.getBranches') throw Object.assign(new Error('x'), {code: 'HTTP_500'}); return {id: 'n'};});
    const tree = await mount(sheet({defaultProjectId: 'p1'}));
    expect(texts(tree).some(text => text.startsWith('Не удалось загрузить ветки'))).toBe(true); expect(has(tree, 'Повторить')).toBe(true);
    await press(tree, 'Создать');
    expect(mockCall).toHaveBeenCalledWith('chats.create', expect.objectContaining({useWorktree: false}), true);
  });
  it('one project is a line «Проект: Название» instead of chips; none is a hint with «Новый проект» that switches the segment', async () => {
    let tree = await mount(sheet({projects: [projects[0]]}));
    expect(texts(tree)).toContain('Проект: Сайт студии');
    act(() => {while (mounted.length) mounted.pop()!.unmount();});
    tree = await mount(sheet({projects: []}));
    expect(texts(tree)).toContain('Проектов пока нет');
    await press(tree, 'Новый проект');
    expect(texts(tree)).toContain('Папка на сервере со своим главным чатом и агентами');
  });
  it('offline: «Создать» is disabled with the caption «Нет связи»', async () => {
    const tree = await mount(sheet({offline: true}));
    expect(texts(tree)).toContain('Нет связи');
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Создать' && node.props.accessibilityState?.disabled === true).length).toBeGreaterThan(0);
  });
  it('a refused write says the one formula under the button and keeps the sheet open', async () => {
    mockCall.mockImplementation(async (path: string) => {if (path === 'chats.create') throw Object.assign(new Error('x'), {code: 'DEVICE_ROLE_FORBIDDEN'}); return notGit;});
    const onClose = jest.fn(), tree = await mount(sheet({onClose}));
    await press(tree, 'Создать');
    expect(texts(tree)).toContain('Для этого телефона отключено владельцем'); expect(onClose).not.toHaveBeenCalled();
  });
  it('the segment «Проект» has the empty / git form and the clone error with the access hint and «Ключи сервера»', async () => {
    const onServerKeys = jest.fn();
    mockCall.mockImplementation(async (path: string) => {if (path === 'projects.createNew') throw Object.assign(new Error('fatal: Authentication failed for repo'), {code: 'HTTP_400'}); return {};});
    const tree = await mount(sheet({start: 'project', onServerKeys}));
    await press(tree, 'Из Git');
    const field = tree.root.findAllByType(TextInput).find(node => node.props.accessibilityLabel === 'Адрес репозитория')!;
    await act(async () => {field.props.onChangeText('https://example.test/a/private.git');});
    await press(tree, 'Создать');
    expect(texts(tree)).toContain('Нужен доступ к репозиторию');
    await press(tree, 'Ключи сервера');
    expect(onServerKeys).toHaveBeenCalled();
  });
});
