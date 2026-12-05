import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {PixelRatio} from 'react-native';
import type {ProjectOverview, ProjectTask} from '../../gora/projects';

jest.mock('../AiMark', () => ({AiMarkTile: () => null}));
const mockCall = jest.fn();
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: (...args: unknown[]) => mockCall(...args)}));
let mockChats: Array<{id: string; name: string}> | null = null;
jest.mock('../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: () => ({data: mockChats, error: '', loading: false, refreshing: false, reload: jest.fn()})}));

import {AiDock, COMPACT_FONT, dockCompact, dockLabel} from '../AiDock';
import {TabBar, lineParts, tabLabel} from '../TabBar';
import {StripView} from '../ConnectionStrip';
import {AgentsSheet, AGENTS_EMPTY, chatNamer} from '../AgentsSheet';
import {SlidingChips} from '../SlidingChips';
import {taskMenuActions} from '../TaskMenu';
import {registerScrollTop} from '../../gora/scroll-top';
import {resetAccess} from '../../gora/device-access';
import {BANNER_TEXT} from '../../gora/shell-state';
import {TAB_LIST, visibleTabs} from '../../tabs';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.restoreAllMocks(); mockCall.mockReset(); mockChats = null; resetAccess();});
const render = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const labels = (tree: renderer.ReactTestRenderer) => [...new Set(tree.root.findAll(node => node.props.accessibilityRole === 'button' && typeof node.props.onPress === 'function').map(node => node.props.accessibilityLabel as string))];
const press = (tree: renderer.ReactTestRenderer, label: string) => act(() => {tree.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0].props.onPress();});

const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't', projectId: 'p', taskChatId: 'c', status: 'running', provider: 'claude-code', model: null, title: 'Задача', ...patch});
const project = (id: string, name: string, tasks: ProjectTask[]): ProjectOverview => ({id, name, path: '/p/' + id, projectChatId: 'pc-' + id, tasks});

describe('the floating «Агенты в работе · N»', () => {
  it('says one number: «Агенты в работе · 3», with the same words for a screen reader', () => {
    jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(1);
    const tree = render(<AiDock count={3} visible onOpen={jest.fn()} onWidth={jest.fn()}/>);
    expect(labels(tree)).toEqual([dockLabel(3)]);
    expect(dockLabel(3)).toBe('Агенты в работе · 3');
    expect(texts(tree).join(' ')).toContain('Агенты в работе');
  });
  it('is not there at zero (no «0», no «Спросить Gora»), nor when hidden (a page, the keyboard, a sheet); it reports width 0 so the bar closes its gap', () => {
    const onWidth = jest.fn();
    const none = render(<AiDock count={0} visible onOpen={jest.fn()} onWidth={onWidth}/>);
    expect(labels(none)).toEqual([]);
    const hidden = render(<AiDock count={4} visible={false} onOpen={jest.fn()} onWidth={onWidth}/>);
    expect(labels(hidden)).toEqual([]);
    expect(onWidth).toHaveBeenCalledWith(0);
  });
  it('a tap opens the list; there is no long press', () => {
    const onOpen = jest.fn();
    const tree = render(<AiDock count={2} visible onOpen={onOpen} onWidth={jest.fn()}/>);
    act(() => {tree.root.findAll(node => node.props.accessibilityRole === 'button')[0].props.onPress();});
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(tree.root.findAll(node => typeof node.props.onLongPress === 'function')).toHaveLength(0);
  });
  it('under a large font it keeps only the mark and the number (the words stay in the label)', () => {
    expect(dockCompact(1)).toBe(false);
    expect(dockCompact(COMPACT_FONT)).toBe(false);
    expect(dockCompact(1.5)).toBe(true);
    jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(1.5);
    const tree = render(<AiDock count={5} visible onOpen={jest.fn()} onWidth={jest.fn()}/>);
    expect(texts(tree).join(' ')).not.toContain('Агенты в работе');
    expect(labels(tree)).toEqual([dockLabel(5)]);
  });
});

describe('the bottom bar', () => {
  const go = jest.fn();
  it('four tabs, the badge says what waits in the name; the top line opens where the pill is, on every tab', () => {
    const tree = render(<TabBar tabs={TAB_LIST} tab="home" go={go} badges={{chats: 3}} gap={180} hidden={false}/>);
    const tabs = tree.root.findAll(node => node.props.accessibilityRole === 'tab' && typeof node.props.onPress === 'function');
    expect(tabs.map(node => node.props.accessibilityLabel)).toEqual(['Главная', 'Чаты, ждёт вас: 3', 'Пространства', 'Сервисы']);
    expect(tabs.map(node => node.props.accessibilityState.selected)).toEqual([true, false, false, false]);
    expect(tabLabel(TAB_LIST[1], 0)).toBe('Чаты');
    expect(lineParts(400, 180)).toEqual({left: 110, right: 110});
    expect(lineParts(400, 0)).toEqual({left: 400, right: 0});
    expect(lineParts(100, 180)).toEqual({left: 100, right: 0});
  });
  it('three tabs without Пространства (the module is off): the active one is still marked, the others keep their labels', () => {
    const tree = render(<TabBar tabs={visibleTabs(id => id !== 'spaces')} tab="more" go={go} badges={{chats: 1}} gap={0} hidden={false}/>);
    const tabs = tree.root.findAll(node => node.props.accessibilityRole === 'tab' && typeof node.props.onPress === 'function');
    expect(tabs.map(node => node.props.accessibilityLabel)).toEqual(['Главная', 'Чаты, ждёт вас: 1', 'Сервисы']);
    expect(tabs.map(node => node.props.accessibilityState.selected)).toEqual([false, false, true]);
  });
  it('a tab that is no longer in the bar selects none and does not crash (the shell moves to Главная)', () => {
    const tree = render(<TabBar tabs={visibleTabs(id => id !== 'spaces')} tab="spaces" go={go} badges={{}} gap={0} hidden={false}/>);
    expect(tree.root.findAll(node => node.props.accessibilityRole === 'tab' && typeof node.props.onPress === 'function')).toHaveLength(3);
  });
  it('a tap on another tab goes there; a second tap on the active tab scrolls its list to the top instead', () => {
    const scrolled = jest.fn(() => true), off = registerScrollTop('chats', scrolled);
    const tree = render(<TabBar tabs={TAB_LIST} tab="chats" go={go} badges={{}} gap={0} hidden={false}/>);
    const tabs = tree.root.findAll(node => node.props.accessibilityRole === 'tab' && typeof node.props.onPress === 'function');
    act(() => tabs[0].props.onPress());
    expect(go).toHaveBeenCalledWith('home');
    go.mockClear();
    act(() => tabs[1].props.onPress());
    expect(go).not.toHaveBeenCalled();
    expect(scrolled).toHaveBeenCalledTimes(1);
    off();
  });
});

describe('the connection strip', () => {
  it('draws the words and one text button; «Подключаемся…» has none; nothing without a banner', () => {
    const retry = jest.fn();
    const bad = render(<StripView banner={{kind: 'offline', text: BANNER_TEXT.offline, action: 'Повторить'}} onRetry={retry}/>);
    expect(texts(bad)).toContain('Нет связи — показаны сохранённые данные');
    press(bad, 'Повторить');
    expect(retry).toHaveBeenCalledTimes(1);
    const wait = render(<StripView banner={{kind: 'connecting', text: 'Подключаемся…', action: null}} onRetry={retry}/>);
    expect(texts(wait)).toContain('Подключаемся…');
    expect(labels(wait)).toEqual([]);
    expect(render(<StripView banner={null} onRetry={retry}/>).toJSON()).toBeNull();
  });
});

describe('the list of agents (A05)', () => {
  const projects = [project('p1', 'Сайт', [task({id: 'a', title: 'Собрать превью', taskSubChatId: 's-a'}), task({id: 'b', title: 'Выбрать название', status: 'needs_input'})])];
  const sheet = (patch: Partial<React.ComponentProps<typeof AgentsSheet>> = {}) => render(<AgentsSheet visible onClose={jest.fn()} projects={projects} runs={[]} headless={[]} helpers={[]} canStop onOpenRow={jest.fn()} onOpenProject={jest.fn()} onAllTasks={jest.fn()} {...patch}/>);
  it('«Ждут вас» first, then the project; the title says no numbers; the footer leads to «Все задачи»', () => {
    const tree = sheet();
    const all = texts(tree);
    expect(all).toContain('Агенты в работе');
    expect(all.indexOf('Ждут вас')).toBeLessThan(all.indexOf('Сайт'));
    expect(all).toContain('Ждёт ответа');
    expect(labels(tree)).toContain('Все задачи');
  });
  it('only a working task has «Остановить»; it asks inline with «Остановить задачу», and stops through cancelTask', async () => {
    mockCall.mockResolvedValue({});
    const tree = sheet();
    expect(labels(tree).filter(label => label.startsWith('Остановить:'))).toEqual(['Остановить: Собрать превью']);
    press(tree, 'Остановить: Собрать превью');
    expect(mockCall).not.toHaveBeenCalled();
    expect(texts(tree)).toContain('Остановить задачу');
    await act(async () => {press(tree, 'Остановить задачу');});
    expect(mockCall).toHaveBeenCalledWith('projectOrchestrator.cancelTask', {taskId: 'a'}, true);
  });
  it('a tap on a row opens it and closes the sheet; the question is answered there, not in the sheet', () => {
    const onOpenRow = jest.fn(), onClose = jest.fn();
    const tree = sheet({onOpenRow, onClose});
    press(tree, 'Выбрать название. Ждёт ответа');
    expect(onClose).toHaveBeenCalled();
    expect(onOpenRow.mock.calls[0][0].task.id).toBe('b');
  });
  it('a phone that only reads has no «Остановить» and one line saying why', () => {
    const tree = sheet({canStop: false});
    expect(labels(tree).some(label => label.startsWith('Остановить'))).toBe(false);
    expect(texts(tree)).toContain('Для этого телефона отключено владельцем');
  });
  it('nothing at work says so in one line', () => {
    expect(texts(sheet({projects: []}))).toContain(AGENTS_EMPTY);
  });
  it('an answer running in a free conversation has its own group; «Остановить» there needs no question', async () => {
    mockCall.mockResolvedValue({});
    const tree = sheet({projects: [], runs: [{id: 'r1', subChatId: 'x', status: 'running'}]});
    expect(texts(tree)).toContain('Беседы');
    await act(async () => {press(tree, 'Остановить: Беседа');});
    expect(mockCall).toHaveBeenCalledWith('runs.cancel', {runId: 'r1'}, true);
  });
  it('names a conversation run after Gora, a project chat or the chat list', () => {
    const name = chatNamer(projects, [{id: 'c1', name: 'Отпуск'}]);
    expect(name({id: 'r', subChatId: 'nope'})).toBeNull();
  });
});

describe('sliding chips', () => {
  const options = [{value: 'all', label: 'Все', count: 12}, {value: 'wait', label: 'Ждут ответа', count: 3}];
  it('says each chip with its number and tells the selected one; a press chooses', () => {
    const onChange = jest.fn();
    const tree = render(<SlidingChips options={options} value="all" onChange={onChange}/>);
    const chips = tree.root.findAll(node => node.props.accessibilityRole === 'button' && typeof node.props.onPress === 'function');
    expect(chips.map(node => node.props.accessibilityLabel)).toEqual(['Все: 12', 'Ждут ответа: 3']);
    expect(chips.map(node => node.props.accessibilityState.selected)).toEqual([true, false]);
    act(() => chips[1].props.onPress());
    expect(onChange).toHaveBeenCalledWith('wait');
  });
});

describe('the actions of a task (A06)', () => {
  const controls = {stop: jest.fn(), retry: jest.fn(), dismiss: jest.fn(), resolve: jest.fn()};
  const open = jest.fn();
  const names = (patch: Partial<ProjectTask>, options?: Parameters<typeof taskMenuActions>[3]) => taskMenuActions(task(patch), controls, open, options).map(action => action.label);
  const asking = {status: 'needs_input' as const, attention: {kind: 'needs_input' as const, reason: 'ждёт ответа', since: 1, error: null, modelUnavailable: false}};
  const failed = {status: 'failed' as const, lastError: 'boom', attention: {kind: 'failed' as const, reason: 'ошибка: boom', since: 1, error: 'boom', modelUnavailable: false}};
  it('a task that waits: «Открыть» and «Отметить решённым»; no «Остановить» (an answer is what it needs)', () => {
    expect(names(asking)).toEqual(['Открыть', 'Отметить решённым']);
  });
  it('a working, queued or stuck task: «Открыть» and «Остановить»', () => {
    expect(names({status: 'running'})).toEqual(['Открыть', 'Остановить']);
    expect(names({status: 'queued'})).toEqual(['Открыть', 'Остановить']);
    expect(names({status: 'stalled'})).toEqual(['Открыть', 'Остановить']);
  });
  it('a failed task: «Повторить…» and «Скрыть» — but «Скрыть» only on a server that can take it back (S-A3)', () => {
    expect(names(failed)).toEqual(['Открыть', 'Повторить…', 'Скрыть']);
    expect(names(failed, {canHide: false})).toEqual(['Открыть', 'Повторить…']);
  });
  it('a finished task has only «Открыть»; no rename, no delete anywhere; a phone that only reads sees only «Открыть»', () => {
    expect(names({status: 'done'})).toEqual(['Открыть']);
    expect(names(failed, {canAct: false})).toEqual(['Открыть']);
    expect(names(asking, {canAct: false})).toEqual(['Открыть']);
  });
  it('«Остановить» is the only danger row', () => {
    const rows = taskMenuActions(task({status: 'running'}), controls, open);
    expect(rows.filter(row => 'danger' in row && row.danger).map(row => row.label)).toEqual(['Остановить']);
  });
});
