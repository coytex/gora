import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {PixelRatio} from 'react-native';

jest.mock('../chat/ChatScreens', () => ({HubScreen: () => null, ChatScreen: () => null, TaskChatScreen: () => null}));
jest.mock('../ProjectScreen', () => ({ProjectScreen: () => null}));
jest.mock('../../components/Avatar', () => ({Avatar: () => null}));
jest.mock('../../components/ConnectionStrip', () => ({ConnectionStrip: () => null}));
jest.mock('../../gora/orchestrator-work', () => ({useOrchestratorWork: () => new Set()}));
jest.mock('../../gora/task-events', () => ({useTaskEvents: () => false}));
const mockToast = {show: jest.fn(), dismiss: jest.fn()};
jest.mock('../../components/Toast', () => ({...jest.requireActual('../../components/Toast'), useToast: () => mockToast}));
type Res = {data: unknown; error: string; code?: string; forbidden?: unknown; loading: boolean; refreshing: boolean; stale: boolean; reload: jest.Mock};
const resources: Record<string, Partial<Res>> = {};
const base = (patch: Partial<Res> = {}): Res => ({data: null, error: '', loading: false, refreshing: false, stale: false, reload: jest.fn(), ...patch});
jest.mock('../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: (path: string | null) => {
  const key = path ? path.split('?')[0] : '';
  return base(resources[key] ?? {});
}}));
const mockCall = jest.fn();
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: (...args: unknown[]) => mockCall(...args)}));

import {ChatsScreen} from '../ChatsScreen';
import {resetAccess, setRole} from '../../gora/device-access';
import {AccountContext} from '../../native';
import {pinStore, pinKey} from '../../gora/pins';
import {markFreshEmpty, resetFreshChats} from '../../gora/fresh-chats';
import {barForced} from '../../gora/bar-hide';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
const flush = () => act(async () => {await Promise.resolve(); await Promise.resolve();});
const render = async () => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(<AccountContext.Provider value="acc"><ChatsScreen/></AccountContext.Provider>); mounted.push(tree);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const press = (tree: renderer.ReactTestRenderer, label: string, event: 'onPress' | 'onLongPress' = 'onPress') => {
  const hit = tree.root.findAll(node => typeof node.props[event] === 'function' && typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.startsWith(label))[0];
  if (!hit) throw new Error(`no «${label}» to ${event}: ${JSON.stringify(tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel).map(node => node.props.accessibilityLabel))}`);
  return act(async () => {hit.props[event]();});
};
const has = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.startsWith(label)).length > 0;

const NOW = Date.now();
const chat = (id: string, name: string, projectId: string, minutes: number, kind = 'workspace') => ({id, name, projectId, kind, updatedAt: NOW - minutes * 60000, archivedAt: null});
const projectsList = [{id: 'p1', name: 'Сайт студии', path: '/p1'}, {id: 'p2', name: 'Бюджет', path: '/p2'}];
const overview = [{id: 'p1', name: 'Сайт студии', path: '/p1', projectChatId: 'pc1', tasks: []}, {id: 'p2', name: 'Бюджет', path: '/p2', projectChatId: 'pc2', tasks: []}];
const viewer = {preset: 'viewer', areas: {chats: 'read', projects: 'read', files: 'read', hub: 'read', terminal: 'none', settings: 'none', devices: 'none', mac: 'none', vault: 'none'}} as never;
function seed() {
  resources['chats.list'] = {data: [chat('c1', 'Идеи для релиза', 'p1', 30), chat('c2', 'Разбор недели', 'p2', 10), chat('c3', 'Только что созданная', 'p2', 1)]};
  resources['projectOrchestrator.overview'] = {data: overview};
  resources['projects.list'] = {data: projectsList};
  resources['projects.missingPaths'] = {data: {ids: []}};
}
beforeEach(async () => {
  jest.useFakeTimers(); Object.keys(resources).forEach(key => delete resources[key]); seed();
  mockCall.mockReset(); mockCall.mockResolvedValue({}); mockToast.show.mockReset();
  resetAccess(); resetFreshChats(); pinStore.reset(); await pinStore.bind('acc');
});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.useRealTimers();});

describe('«Чаты»', () => {
  it('the list keeps its subviews: a sticky «Беседы» under many projects must not crash on Android', async () => {
    const tree = await render(), list = tree.root.findAll(node => node.props.stickyHeaderIndices !== undefined && typeof node.props.renderItem === 'function')[0];
    expect(list.props.removeClippedSubviews).toBe(false);
  });
  it('Gora first, the projects, then the conversations under «Беседы» with «Архив» in the header of the group', async () => {
    const tree = await render(), all = texts(tree);
    expect(all.indexOf('Gora')).toBeLessThan(all.indexOf('Проекты'));
    expect(all.indexOf('Проекты')).toBeLessThan(all.indexOf('Беседы'));
    expect(all).toEqual(expect.arrayContaining(['Сайт студии', 'Бюджет', 'Идеи для релиза', 'Разбор недели']));
    expect(has(tree, 'Архив')).toBe(true);
    expect(has(tree, 'Новая беседа или проект')).toBe(true);
    expect(all).not.toContain('Архив бесед');
  });
  it('a conversation made a moment ago with no message is not in the list', async () => {
    markFreshEmpty('c3');
    expect(texts(await render())).not.toContain('Только что созданная');
  });
  it('a pinned conversation rises in its group and its line has the pin', async () => {
    pinStore.toggle(pinKey.chat('c1'));
    const tree = await render(), all = texts(tree);
    expect(all.indexOf('Идеи для релиза')).toBeLessThan(all.indexOf('Разбор недели'));
    expect(has(tree, 'Идеи для релиза. Сайт студии · 30 мин назад. Закреплена')).toBe(true);
  });
  it('the empty state offers «Новый проект»; a role that cannot write has no button and no «+»', async () => {
    resources['chats.list'] = {data: []}; resources['projectOrchestrator.overview'] = {data: []};
    let tree = await render();
    expect(texts(tree)).toContain('Здесь будут ваши чаты'); expect(has(tree, 'Новый проект')).toBe(true);
    act(() => tree.unmount()); mounted.pop();
    setRole(viewer);
    tree = await render();
    expect(has(tree, 'Новый проект')).toBe(false); expect(has(tree, 'Новая беседа или проект')).toBe(false);
  });
  it('loading shows Gora and skeleton rows; an error with nothing cached says what and offers «Повторить»; offline says «Нет связи»', async () => {
    resources['chats.list'] = {data: null, loading: true}; resources['projectOrchestrator.overview'] = {data: null, loading: true};
    expect(texts(await render())).toContain('Gora');
    resources['chats.list'] = {data: null, error: 'Не удалось связаться'}; resources['projectOrchestrator.overview'] = {data: []};
    let tree = await render();
    expect(texts(tree)).toContain('Не удалось загрузить чаты'); expect(has(tree, 'Повторить')).toBe(true);
    resources['chats.list'] = {data: null, error: 'Нет связи', code: 'NETWORK_UNCERTAIN'};
    tree = await render();
    expect(texts(tree)).toContain('Нет связи');
  });
  it('a refused read replaces the list with «Нет доступа для этого телефона», no retry of the call', async () => {
    resources['chats.list'] = {data: null, forbidden: {area: 'chats', reason: 'area', role: 'custom'}};
    const tree = await render();
    expect(texts(tree)).toContain('Нет доступа для этого телефона');
    expect(has(tree, 'Повторить')).toBe(false); expect(has(tree, 'Проверить снова')).toBe(true);
  });
  it('data on screen stays when a refresh fails: one thin line with «Повторить»', async () => {
    resources['chats.list'] = {...resources['chats.list'], error: 'Не удалось обновить'};
    const tree = await render();
    expect(texts(tree)).toContain('Идеи для релиза'); expect(texts(tree)).toContain('Не удалось обновить');
  });
  it('a project that has no folder on the server says so', async () => {
    resources['projects.missingPaths'] = {data: {ids: ['p2']}};
    expect(texts(await render())).toContain('Папки нет на сервере');
  });
  it('the large font moves the number of agents under the name', async () => {
    jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(1.6);
    resources['projectOrchestrator.overview'] = {data: [{...overview[0], tasks: [{id: 't1', projectId: 'p1', taskChatId: 'tc1', status: 'running', provider: 'x', model: null, title: 'Собрать', execution: {activeRunIds: ['r']}} as never]}, overview[1]]};
    const all = texts(await render());
    expect(all.some(text => /агентов: 1/.test(text))).toBe(true);
    jest.restoreAllMocks();
  });
});

describe('the selection mode', () => {
  it('a long press on a conversation starts it: «Выбрано 1», «Отмена», «Все», the bar is hidden, the panel has «В архив» and, for one, «Переименовать» and «Закрепить»', async () => {
    const tree = await render();
    await press(tree, 'Идеи для релиза', 'onLongPress');
    const all = texts(tree);
    expect(all).toContain('Отмена'); expect(all).toContain('Все');
    expect(has(tree, 'Выбрано 1')).toBe(true);
    expect(barForced().hidden).toBe(true);
    expect(has(tree, 'В архив')).toBe(true); expect(has(tree, 'Переименовать')).toBe(true); expect(has(tree, 'Закрепить')).toBe(true);
    await press(tree, 'Разбор недели');
    expect(has(tree, 'Выбрано 2')).toBe(true);
    expect(has(tree, 'Переименовать')).toBe(false); expect(has(tree, 'Закрепить')).toBe(false);
    await press(tree, 'Отмена');
    expect(barForced().hidden).toBe(false); expect(has(tree, 'Выбрано')).toBe(false);
  });
  it('«В архив» archives at once with a toast «Отменить» that restores', async () => {
    const tree = await render();
    await press(tree, 'Идеи для релиза', 'onLongPress'); await press(tree, 'Разбор недели');
    await press(tree, 'В архив');
    await flush();
    expect(mockCall).toHaveBeenCalledWith('chats.archiveBatch', {chatIds: ['c1', 'c2']}, true);
    const [text, tone, action] = mockToast.show.mock.calls.at(-1)!;
    expect(text).toBe('2 беседы в архиве'); expect(tone).toBe('success'); expect(action.label).toBe('Отменить');
    mockCall.mockClear();
    await act(async () => {action.onPress();}); await flush();
    expect(mockCall).toHaveBeenCalledWith('chats.restore', {id: 'c1'}, true);
    expect(mockCall).toHaveBeenCalledWith('chats.restore', {id: 'c2'}, true);
    expect(barForced().hidden).toBe(false);
  });
  it('a half-done archive says «Не удалось 1 из 3» and the failed one stays selected', async () => {
    resources['chats.list'] = {data: [chat('c1', 'Один', 'p1', 5), chat('c2', 'Два', 'p1', 6), chat('c3', 'Три', 'p1', 7)]};
    mockCall.mockImplementation(async (path: string, input: {id?: string}) => {
      if (path === 'chats.archiveBatch') throw Object.assign(new Error('x'), {code: 'ITEM_NOT_FOUND'});
      if (path === 'chats.archive' && input.id === 'c2') throw Object.assign(new Error('x'), {code: 'ITEM_NOT_FOUND'});
      return {};
    });
    const tree = await render();
    await press(tree, 'Один', 'onLongPress'); await press(tree, 'Два'); await press(tree, 'Три');
    await press(tree, 'В архив'); await flush();
    expect(mockToast.show.mock.calls.at(-1)![0]).toBe('Не удалось 1 из 3');
    expect(has(tree, 'Выбрано 1')).toBe(true);
  });
  it('«Закрепить» pins without a toast and leaves the mode', async () => {
    const tree = await render();
    await press(tree, 'Идеи для релиза', 'onLongPress'); await press(tree, 'Закрепить');
    expect(pinStore.isPinned('chat:c1')).toBe(true);
    expect(mockToast.show).not.toHaveBeenCalled();
    expect(has(tree, 'Выбрано')).toBe(false);
  });
  it('«Переименовать» puts the field into the row and saves the new name', async () => {
    const tree = await render();
    await press(tree, 'Идеи для релиза', 'onLongPress'); await press(tree, 'Переименовать');
    const field = tree.root.findAll(node => node.props.accessibilityLabel === 'Название беседы' && typeof node.props.onChangeText === 'function')[0];
    expect(field.props.value).toBe('Идеи для релиза');
    await act(async () => {field.props.onChangeText('  Идеи на ноябрь ');});
    await press(tree, 'Сохранить'); await flush();
    expect(mockCall).toHaveBeenCalledWith('chats.rename', {id: 'c1', name: 'Идеи на ноябрь'}, true);
  });
  it('a phone that only reads can select and pin, nothing else', async () => {
    setRole(viewer);
    const tree = await render();
    await press(tree, 'Идеи для релиза', 'onLongPress');
    expect(has(tree, 'Закрепить')).toBe(true); expect(has(tree, 'В архив')).toBe(false); expect(has(tree, 'Переименовать')).toBe(false);
    await press(tree, 'Разбор недели');
    expect(texts(tree)).toContain('Для этого телефона отключено владельцем');
  });
  it('a project is not selectable: its long press opens the actions (pin, settings)', async () => {
    const tree = await render();
    await press(tree, 'Проект Сайт студии', 'onLongPress');
    expect(has(tree, 'Выбрано')).toBe(false);
    const all = texts(tree);
    expect(all).toContain('Закрепить'); expect(all).toContain('Настройки проекта');
  });
});

describe('the search', () => {
  it('opens under the header, filters all groups by name; the project filter shows with two projects', async () => {
    const tree = await render();
    await press(tree, 'Поиск по чатам');
    expect(has(tree, 'Найти чат')).toBe(true);
    expect(has(tree, 'Проект: Все')).toBe(true);
    const field = tree.root.findAll(node => node.props.accessibilityLabel === 'Найти чат' && typeof node.props.onChangeText === 'function')[0];
    await act(async () => {field.props.onChangeText('разбор');});
    expect(texts(tree)).toContain('Разбор недели'); expect(texts(tree)).not.toContain('Идеи для релиза');
    await act(async () => {field.props.onChangeText('zzz');});
    expect(texts(tree)).toContain('Ничего не найдено');
  });
});
