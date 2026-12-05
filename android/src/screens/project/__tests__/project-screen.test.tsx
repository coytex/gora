import React from 'react';
import {Text, View} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import type {ProjectTask} from '../../../gora/projects';

const mockToast = {show: jest.fn()};
const mockPush = jest.fn(), mockPop = jest.fn();
let mockData: Record<string, unknown> = {};
let mockForbidden: Record<string, unknown> = {};
const mockCall = jest.fn();
jest.mock('../../../api', () => ({
  invalidate: jest.fn(), useInvalidation: jest.fn(),
  useResource: (path: string | null) => {
    const name = path ? path.split('?')[0] : '';
    return {data: name && name in mockData ? mockData[name] : null, error: '', loading: false, refreshing: false, stale: false, status: 0, code: '', forbidden: mockForbidden[name] ?? null, reload: jest.fn().mockResolvedValue(undefined), setData: jest.fn()};
  },
}));
jest.mock('../../../native', () => ({...jest.requireActual('../../../native'), call: (...args: unknown[]) => mockCall(...args), Native: {copyText: jest.fn()}}));
jest.mock('../../../nav', () => ({useNav: () => ({push: mockPush, pop: mockPop}), useScreenActive: () => true}));
jest.mock('../../../tabs', () => ({...jest.requireActual('../../../tabs'), useTabs: () => ({openProfile: jest.fn()})}));
jest.mock('../../../components/Toast', () => ({...jest.requireActual('../../../components/Toast'), useToast: () => mockToast}));
jest.mock('../../../gora/task-events', () => ({useTaskEvents: () => false, taskPoll: () => undefined}));
const mockTargets: Array<{chatId: string; subChatId: string | null}> = [];
jest.mock('../../chat/Conversation', () => ({Conversation: (props: {target: {chatId: string; subChatId: string | null}}) => {mockTargets.push(props.target); return null;}}));
jest.mock('../../chat/ChatScreens', () => ({TaskChatScreen: () => null, ChatScreen: () => null, HubScreen: () => null}));
jest.mock('../../WaitingScreen', () => ({useWaitingList: () => ({data: mockData['waiting.list'] ?? null, error: '', loading: false, refreshing: false, reload: jest.fn()})}));
jest.mock('../../settings/ModelsScreen', () => ({ModelPickerScreen: () => null}));

import {ProjectScreen} from '../../ProjectScreen';
import {rememberProjectChat} from '../../../gora/projects';
import {ENSURE_DEADLINE_MS} from '../../../gora/project-tasks';
import {forgetWorkspaces} from '../../../gora/project-workspace';
import {registerProjectPane, resetProjectPanes} from '../pages';
import {PRESET_AREAS, resetAccess, setRole} from '../../../gora/device-access';
import {dispatchBack, resetBack} from '../../../gora/back';
import {NO_ACCESS_TITLE} from '../../../components/NoAccess';
import {setProjectIntent} from '../../../gora/project-intent';
import {ResultsScreen} from '../ResultsScreen';
import {ProjectSettings} from '../ProjectSettings';
import {usePreviewFullscreen} from '../../../gora/preview-fullscreen';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); resetAccess(); resetBack(); resetProjectPanes(); forgetWorkspaces(); mockData = {}; mockForbidden = {};});
beforeEach(() => {
  mockTargets.length = 0;
  mockToast.show.mockReset(); mockPush.mockReset(); mockPop.mockReset(); mockCall.mockReset();
  rememberProjectChat('p1', {chatId: 'pc', subChatId: 'sub'});
  mockCall.mockImplementation(async (procedure: string) => {
    if (procedure === 'projects.missingPaths') return {ids: []};
    if (procedure === 'changes.getStatus') return {branch: 'main', staged: [], unstaged: [], untracked: []};
    return null;
  });
});
const Stub = (label: string) => () => <View><Text>{label}</Text></View>;
const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't1', projectId: 'p1', taskChatId: 'tc1', status: 'running', provider: 'claude-code', model: null, title: 'Собрать превью', ...patch} as ProjectTask);
const mount = async () => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(<ProjectScreen projectId="p1" name="Gora Mobile"/>); mounted.push(tree);}); await act(async () => {await Promise.resolve();}); return tree;};
const tabs = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => node.props.accessibilityRole === 'tab' && typeof node.props.onPress === 'function').map(node => node.props.accessibilityLabel as string);
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const tab = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => node.props.accessibilityRole === 'tab' && node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];
const withFolder = () => {mockData = {'projects.list': [{id: 'p1', name: 'Gora Mobile', path: '/srv/p1'}], 'projectOrchestrator.tasks': []};};

describe('D4 the project chat opens once', () => {
  it('a project whose chat the list primed without its sub-chat id opens the conversation once, at the sub-chat (not first by chat id)', async () => {
    mockData = {'projects.list': [{id: 'p1', name: 'Gora Mobile', path: '/srv/p1'}], 'projectOrchestrator.tasks': []};
    rememberProjectChat('p1', {chatId: 'pc', subChatId: null});
    mockCall.mockImplementation(async (procedure: string) => {
      if (procedure === 'projectOrchestrator.ensure') return {chatId: 'pc', subChatId: 'sub-learnt'};
      if (procedure === 'projects.missingPaths') return {ids: []};
      return null;
    });
    await mount();
    await act(async () => {await Promise.resolve(); await Promise.resolve();});
    expect(mockTargets.length).toBeGreaterThan(0);
    expect(mockTargets.every(target => target.subChatId === 'sub-learnt')).toBe(true);
    expect(new Set(mockTargets.map(target => `${target.chatId}:${target.subChatId}`)).size).toBe(1);
  });
  it('while the sub-chat id is unknown and ensure fails, the screen says so with «Повторить» instead of a conversation that never opens', async () => {
    rememberProjectChat('p1', {chatId: 'pc', subChatId: null});
    mockCall.mockImplementation(async (procedure: string) => {if (procedure === 'projectOrchestrator.ensure') throw {code: 'NETWORK_UNCERTAIN'}; return null;});
    const tree = await mount();
    await act(async () => {await Promise.resolve(); await Promise.resolve();});
    expect(mockTargets).toHaveLength(0);
    expect(texts(tree)).toContain('Не удалось открыть проект');
  });
});

describe('D8 the wait for the project sub-chat id ends', () => {
  it('an ensure that never answers ends in «Не удалось открыть проект» with «Повторить» that asks again', async () => {
    jest.useFakeTimers();
    try {
      rememberProjectChat('p1', {chatId: 'pc', subChatId: null});
      let asked = 0;
      mockCall.mockImplementation((procedure: string) => {if (procedure === 'projectOrchestrator.ensure') {asked++; return asked === 1 ? new Promise(() => {}) : Promise.resolve({chatId: 'pc', subChatId: 'sub-late'});} return Promise.resolve(null);});
      const tree = await mount();
      expect(texts(tree)).not.toContain('Не удалось открыть проект');
      await act(async () => {jest.advanceTimersByTime(ENSURE_DEADLINE_MS + 100);});
      expect(texts(tree)).toContain('Не удалось открыть проект');
      const again = tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel === 'Повторить')[0];
      await act(async () => {again.props.onPress();});
      await act(async () => {await Promise.resolve(); await Promise.resolve();});
      expect(asked).toBe(2);
      expect(mockTargets.some(target => target.subChatId === 'sub-late')).toBe(true);
    } finally {jest.useRealTimers();}
  });
});

describe('B01 the project screen', () => {
  it('the row is Чат · Задачи · Проект while Превью and Изменения have no pane yet (an empty pane is never shipped)', async () => {
    withFolder();
    expect(tabs(await mount())).toEqual(['Чат', 'Задачи', 'Проект']);
  });
  it('with both panes, a folder and a git repository: five segments, each with its own word', async () => {
    withFolder(); registerProjectPane('preview', Stub('превью')); registerProjectPane('changes', Stub('изменения'));
    expect(tabs(await mount())).toEqual(['Чат', 'Задачи', 'Превью', 'Изменения', 'Проект']);
  });
  it('a folder that is not a repository hides only «Изменения»', async () => {
    withFolder(); registerProjectPane('preview', Stub('превью')); registerProjectPane('changes', Stub('изменения'));
    mockCall.mockImplementation(async (procedure: string) => {if (procedure === 'changes.getStatus') throw new Error('not a git repository'); return procedure === 'projects.missingPaths' ? {ids: []} : null;});
    expect(tabs(await mount())).toEqual(['Чат', 'Задачи', 'Превью', 'Проект']);
  });
  it('a project without a folder shows only Чат · Задачи · Проект and the line «Папки проекта нет на сервере» with a way to the settings', async () => {
    mockData = {'projects.list': [{id: 'p1', name: 'Gora Mobile', path: '/srv/p1'}], 'projectOrchestrator.tasks': []};
    registerProjectPane('preview', Stub('превью')); registerProjectPane('changes', Stub('изменения'));
    mockCall.mockImplementation(async (procedure: string) => procedure === 'projects.missingPaths' ? {ids: ['p1']} : null);
    const tree = await mount();
    expect(tabs(tree)).toEqual(['Чат', 'Задачи', 'Проект']);
    expect(texts(tree)).toContain('Папки проекта нет на сервере');
    const button = tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Настройки проекта' && typeof node.props.onPress === 'function')[0];
    act(() => {button.props.onPress();});
    expect(mockPush).toHaveBeenCalled();
  });
  it('a phone that is not the owner never calls missingPaths (an owner-only call)', async () => {
    withFolder(); setRole({preset: 'projects', areas: PRESET_AREAS.projects});
    await mount();
    expect(mockCall.mock.calls.map(item => item[0])).not.toContain('projects.missingPaths');
    expect(mockCall.mock.calls.map(item => item[0])).toContain('changes.getStatus');
  });
  it('the dot of «Задачи» says in its name how many wait; the subtitle counts who works and who waits', async () => {
    mockData = {'projects.list': [{id: 'p1', name: 'Gora Mobile', path: '/srv/p1'}], 'projectOrchestrator.tasks': [task({}), task({id: 't2', taskChatId: 'tc2', status: 'needs_input', title: 'Вопрос', attention: {kind: 'needs_input', reason: 'ждёт ответа', since: 1, error: null, modelUnavailable: false}})]};
    const tree = await mount();
    expect(tabs(tree)).toContain('Задачи, ждут вас: 1');
    expect(tree.root.findAll(node => node.props.accessibilityLabel === '1 работает · 1 ждёт тебя').length).toBeGreaterThan(0);
  });
  it('the dot of «Проект» appears only for versions that wait for a decision', async () => {
    withFolder();
    mockData['waiting.list'] = {blocked: 0, items: [{kind: 'result', id: 'c', projectId: 'p1', projectName: 'Gora Mobile'}, {kind: 'question', id: 'q', projectId: 'p1', projectName: 'Gora Mobile'}, {kind: 'result', id: 'x', projectId: 'other', projectName: 'Другой'}]};
    expect(tabs(await mount())).toContain('Проект, версии ждут решения: 1');
  });
  const selected = (tree: renderer.ReactTestRenderer) => [...new Set(tree.root.findAll(node => node.props.accessibilityRole === 'tab' && node.props.accessibilityState?.selected === true).map(node => node.props.accessibilityLabel as string))];
  it('Back: from another segment first to «Чат» (one press); on «Чат» the project leaves Back to the stack', async () => {
    withFolder();
    const tree = await mount();
    await act(async () => {tab(tree, 'Проект').props.onPress();});
    expect(selected(tree)).toEqual(['Проект']);
    let consumed = false;
    act(() => {consumed = dispatchBack(false);});
    expect(consumed).toBe(true);
    expect(selected(tree)).toEqual(['Чат']);
    act(() => {consumed = dispatchBack(false);});
    expect(consumed).toBe(false);
  });
  it('a segment opened by a link returns to the segment it came from with one Back, then to «Чат»', async () => {
    withFolder();
    let go: (segment: 'chat' | 'tasks' | 'preview' | 'changes' | 'project') => void = () => {};
    registerProjectPane('preview', props => {go = props.go; return <Text>превью</Text>;}); registerProjectPane('changes', Stub('изменения'));
    const tree = await mount();
    await act(async () => {tab(tree, 'Превью').props.onPress();});
    await act(async () => {go('changes');});
    expect(selected(tree)).toEqual(['Изменения']);
    act(() => {dispatchBack(false);});
    expect(selected(tree)).toEqual(['Превью']);
    act(() => {dispatchBack(false);});
    expect(selected(tree)).toEqual(['Чат']);
  });
  it('the header closes the project with an X («Закрыть проект»), not an arrow', async () => {
    withFolder();
    const tree = await mount();
    const labels = tree.root.findAll(node => node.props.accessibilityRole === 'button' && typeof node.props.accessibilityLabel === 'string').map(node => node.props.accessibilityLabel);
    expect(labels).toContain('Закрыть проект'); expect(labels).not.toContain('Назад');
    const close = tree.root.findAll(node => node.props.accessibilityLabel === 'Закрыть проект' && typeof node.props.onPress === 'function')[0];
    act(() => {close.props.onPress();});
    expect(mockPop).toHaveBeenCalledTimes(1);
  });
  it('the preview in full screen hides the header and the segment row, leaving brings them back', async () => {
    withFolder();
    let tell: (on: boolean) => void = () => {};
    registerProjectPane('preview', () => {tell = usePreviewFullscreen(); return <Text>превью</Text>;}); registerProjectPane('changes', Stub('изменения'));
    const tree = await mount();
    await act(async () => {tab(tree, 'Превью').props.onPress();});
    const hidden = () => {
      let n: renderer.ReactTestInstance | null = tree.root.findAll(node => node.props.accessibilityLabel === 'Закрыть проект' && typeof node.props.onPress === 'function')[0];
      while (n) {if (JSON.stringify(n.props.style ?? '').includes('"display":"none"')) return true; n = n.parent;}
      return false;
    };
    expect(hidden()).toBe(false);
    act(() => {tell(true);}); expect(hidden()).toBe(true);
    act(() => {tell(false);}); expect(hidden()).toBe(false);
  });
  it('the site scrolling down folds the header and the segment row (touches pass through), up brings them back; the header is one 48 dp row', async () => {
    withFolder();
    let chrome: (on: boolean) => void = () => {};
    registerProjectPane('preview', (props: {onChrome?: (on: boolean) => void}) => {chrome = props.onChrome!; return <Text>превью</Text>;}); registerProjectPane('changes', Stub('изменения'));
    const tree = await mount();
    await act(async () => {tab(tree, 'Превью').props.onPress();});
    const wrapper = () => {
      let n: renderer.ReactTestInstance | null = tree.root.findAll(node => node.props.accessibilityLabel === 'Закрыть проект' && typeof node.props.onPress === 'function')[0];
      while (n && n.props.pointerEvents === undefined) n = n.parent;
      return n;
    };
    expect(wrapper()!.props.pointerEvents).toBe('auto');
    act(() => {chrome(false);}); expect(wrapper()!.props.pointerEvents).toBe('none');
    act(() => {chrome(true);}); expect(wrapper()!.props.pointerEvents).toBe('auto');
    const head = tree.root.findAll(node => node.props.accessibilityRole === 'header')[0].parent!;
    expect(JSON.stringify(head.props.style)).toContain('"minHeight":48');
  });
  it('a page asked for by a link (a push, the long press in Чаты) is pushed over «Проект» once the project is ready', async () => {
    withFolder();
    setProjectIntent('p1', {page: 'results'});
    let tree = await mount();
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush.mock.calls[0][0].type).toBe(ResultsScreen);
    expect(selected(tree)).toEqual(['Проект']);
    act(() => {dispatchBack(false);});
    expect(selected(tree)).toEqual(['Чат']);
    act(() => {mounted.pop()!.unmount();}); mockPush.mockReset();
    setProjectIntent('p1', {page: 'settings'});
    tree = await mount();
    expect(mockPush.mock.calls[0][0].type).toBe(ProjectSettings);
  });
  it('the dot of «Изменения» does not wait for the pane: the folder is read again when the last agent finishes', async () => {
    withFolder();
    registerProjectPane('changes', Stub('изменения'));
    mockData['projectOrchestrator.tasks'] = [task({status: 'running'})];
    const tree = await mount();
    const probes = () => mockCall.mock.calls.filter(args => args[0] === 'changes.getStatus').length;
    const before = probes();
    mockData['projectOrchestrator.tasks'] = [task({status: 'done'})];
    await act(async () => {tree.update(<ProjectScreen projectId="p1" name="Gora Mobile"/>);});
    await act(async () => {await Promise.resolve();});
    expect(probes()).toBeGreaterThan(before);
  });
  it('tapping the glyph of a segment is not a step of Back: after two taps one press still goes to «Чат»', async () => {
    withFolder();
    const tree = await mount();
    await act(async () => {tab(tree, 'Задачи').props.onPress();});
    await act(async () => {tab(tree, 'Проект').props.onPress();});
    act(() => {dispatchBack(false);});
    expect(selected(tree)).toEqual(['Чат']);
  });
  it('the «…» menu on a segment that is not the chat: project actions (rename, archive, settings, delete) and «Остановить все задачи», no chat or task actions', async () => {
    mockData = {'projects.list': [{id: 'p1', name: 'Gora Mobile', path: '/srv/p1'}], 'projectOrchestrator.tasks': [task({})]};
    const tree = await mount();
    await act(async () => {tab(tree, 'Задачи').props.onPress();});
    act(() => {tree.root.findAll(node => node.props.accessibilityLabel === 'Действия проекта' && typeof node.props.onPress === 'function')[0].props.onPress();});
    const labels = tree.root.findAll(node => typeof node.props.onPress === 'function' && !!node.props.accessibilityLabel).map(node => node.props.accessibilityLabel as string);
    expect(labels.some(label => label.startsWith('Остановить все задачи (1)'))).toBe(true);
    expect(labels).toEqual(expect.arrayContaining(['Закрепить', 'Переименовать', 'В архив', 'Настройки проекта', 'Удалить…']));
    expect(labels).not.toContain('Обновить задачи');
    expect(labels).not.toContain('Отметить решённым (ждут ответа: 1)');
  });
  it('a role without the projects area gets «Нет доступа», not an empty screen', async () => {
    withFolder(); setRole({preset: 'custom', areas: {...PRESET_AREAS.viewer, projects: 'none'}});
    expect(texts(await mount())).toContain(NO_ACCESS_TITLE);
  });
});
