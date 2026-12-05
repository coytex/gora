import React from 'react';
import renderer, {act} from 'react-test-renderer';
import type {WaitingList} from '../../gora/waiting';

const mockApi = {accept: jest.fn(), reject: jest.fn(), resolve: jest.fn(), stubNeed: jest.fn(), rework: jest.fn(), answer: jest.fn(), probeUndo: jest.fn(), reopen: jest.fn(), hideResults: jest.fn(), unhideResults: jest.fn(), probeUnhide: jest.fn()};
const mockToast = {show: jest.fn()};
let mockData: WaitingList | null = null;
jest.mock('../../api', () => ({invalidate: jest.fn(), useResource: () => ({data: mockData, error: '', loading: false, refreshing: false, reload: jest.fn().mockResolvedValue(undefined)})}));
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: jest.fn()}));
jest.mock('../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn()}), useScreenActive: () => true}));
jest.mock('../../tabs', () => ({useTabs: () => ({go: jest.fn()})}));
jest.mock('../../gora/device', () => ({notifications: {status: jest.fn().mockResolvedValue({notifications: true})}}));
jest.mock('../../gora/waiting-native', () => ({waitingNative: {takeOpen: jest.fn().mockResolvedValue(false), onOpen: () => () => undefined, requestNotifications: jest.fn()}}));
jest.mock('../../gora/waiting', () => ({...jest.requireActual('../../gora/waiting'), useWaitingEvents: () => false, get waitingApi() {return mockApi;}, loadPicture: jest.fn().mockResolvedValue(null)}));
jest.mock('../../components/ImageViewer', () => ({ImageViewer: () => null}));
jest.mock('../../components/Skeleton', () => ({CardSkeleton: () => null}));
jest.mock('../../components/Toast', () => ({...jest.requireActual('../../components/Toast'), useToast: () => mockToast}));

import {ELSEWHERE_TEXT, EMPTY_TEXT, WaitingScreen, projectChips} from '../WaitingScreen';
import {PRESET_AREAS, resetAccess, setRole} from '../../gora/device-access';
import {NO_ACCESS_TITLE} from '../../components/NoAccess';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mountedTrees: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mountedTrees.length) mountedTrees.pop()!.unmount();}); resetAccess(); jest.runOnlyPendingTimers(); jest.useRealTimers();});
beforeEach(() => {jest.useFakeTimers(); Object.values(mockApi).forEach(fn => fn.mockReset()); mockToast.show.mockReset(); mockApi.probeUndo.mockResolvedValue(true);});
const mount = () => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(<WaitingScreen/>); mountedTrees.push(tree);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const button = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];

const base = {createdAt: 1, chatId: 'ch', chatName: 'Шапка'};
const question = (id: string, project: string, patch: object = {}) => ({kind: 'question', id, projectId: project, projectName: project === 'p1' ? 'Сайт' : 'Бюджет', ...base, what: `Вопрос ${id}?`, placeholder: '', where: '', blocks: 0, ...patch}) as never;
const result = (id: string, project: string, patch: object = {}) => ({kind: 'result', id, projectId: project, projectName: project === 'p1' ? 'Сайт' : 'Бюджет', ...base, chatId: 'ch-' + id, summary: 'Поправил шапку', files: 2, added: 5, removed: 1, sizes: ['phone'], shotsAt: 1, shotsFailed: false, state: 'waiting', madeUp: [], madeUpPending: 0, blocks: 0, ...patch}) as never;

describe('A02 «Ждёт вас»', () => {
  it('the title and the subtitle count questions and versions in words', () => {
    mockData = {items: [question('q1', 'p1'), question('q2', 'p1'), result('c1', 'p1'), result('c2', 'p1'), result('c3', 'p1')], blocked: 0};
    const all = texts(mount());
    expect(all).toContain('Ждёт вас');
    expect(all).toContain('2 вопроса · 3 версии');
  });
  it('nothing waits: one line «Ничего не ждёт», no «Всё решено»', () => {
    mockData = {items: [], blocked: 0};
    const all = texts(mount());
    expect(all).toContain(EMPTY_TEXT);
    expect(all).not.toContain('Всё решено');
  });
  it('chips of projects with something to decide appear from two projects; choosing one narrows the list', () => {
    expect(projectChips([{projectId: 'p1', projectName: 'Сайт'}])).toEqual([]);
    mockData = {items: [question('q1', 'p1'), question('q2', 'p2')], blocked: 0};
    expect(projectChips(mockData.items)).toEqual([{value: 'all', label: 'Все'}, {value: 'p1', label: 'Сайт'}, {value: 'p2', label: 'Бюджет'}]);
    const tree = mount();
    expect(texts(tree)).toEqual(expect.arrayContaining(['Вопрос q1?', 'Вопрос q2?']));
    act(() => button(tree, 'Бюджет').props.onPress());
    const after = texts(tree);
    expect(after).toContain('Вопрос q2?');
    expect(after).not.toContain('Вопрос q1?');
  });
  it('a question: «Ответить» (waits for text) and «Решу позже» with its one line of explanation', () => {
    mockData = {items: [question('q1', 'p1', {where: 'шапка', placeholder: '+7 000'})], blocked: 0};
    const tree = mount();
    const all = texts(tree);
    expect(all).toContain('Агент возьмёт временное значение, ответить можно позже');
    expect(all).toContain('Где: шапка');
    expect(all).toContain('Сейчас там: +7 000');
    expect(button(tree, 'Ответить').props.accessibilityState.disabled).toBe(true);
    expect(button(tree, 'Решу позже')).toBeTruthy();
  });
  it('«Скрыть старые» is at once with «Отменить» when the server can take it back', async () => {
    mockData = {items: [result('c1', 'p1')], blocked: 0};
    mockApi.probeUnhide.mockResolvedValue(true);
    mockApi.hideResults.mockResolvedValue({ok: true});
    mockApi.unhideResults.mockResolvedValue({ok: true});
    const tree = mount();
    await act(async () => {button(tree, 'Скрыть старые').props.onPress();});
    expect(mockApi.hideResults).toHaveBeenCalledWith(['c1']);
    const [text, tone, action] = mockToast.show.mock.calls[0];
    expect([text, tone, action.label, action.duration]).toEqual(['Скрыто 1', 'info', 'Отменить', 6000]);
    await act(async () => {action.onPress();});
    expect(mockApi.unhideResults).toHaveBeenCalledWith(['c1']);
  });
  it('without the undo on the server it asks once, with the verb on the button', async () => {
    mockData = {items: [result('c1', 'p1')], blocked: 0};
    mockApi.probeUnhide.mockResolvedValue(false);
    const tree = mount();
    await act(async () => {button(tree, 'Скрыть старые').props.onPress(); await Promise.resolve();});
    act(() => {jest.advanceTimersByTime(400);});
    expect(mockApi.hideResults).not.toHaveBeenCalled();
    expect(texts(tree)).toEqual(expect.arrayContaining(['Скрыть старые результаты?', 'Скрыть']));
  });
  it('a question decided elsewhere while the owner was typing stays, grey, with «Уже решено на другом устройстве»', () => {
    mockData = {items: [question('q1', 'p1')], blocked: 0};
    const tree = mount();
    const input = tree.root.findAll(node => node.props.accessibilityLabel === 'Ваш ответ' && typeof node.props.onChangeText === 'function')[0];
    act(() => input.props.onChangeText('Агенты'));
    mockData = {items: [], blocked: 0};
    act(() => {tree.update(<WaitingScreen/>);});
    const all = texts(tree);
    expect(all).toContain(ELSEWHERE_TEXT);
    expect(all).toContain('Вопрос q1?');
    expect(all).not.toContain(EMPTY_TEXT);
    expect(button(tree, 'Ответить')).toBeUndefined();
  });
  it('a question the owner never typed in simply disappears', () => {
    mockData = {items: [question('q1', 'p1')], blocked: 0};
    const tree = mount();
    mockData = {items: [], blocked: 0};
    act(() => {tree.update(<WaitingScreen/>);});
    expect(texts(tree)).not.toContain(ELSEWHERE_TEXT);
    expect(texts(tree)).toContain(EMPTY_TEXT);
  });
});

describe('A02 for a role', () => {
  it('a viewer reads the blocks, sees the buttons and the field disabled with the lock caption; no «Скрыть старые»', () => {
    setRole({preset: 'viewer', areas: PRESET_AREAS.viewer});
    mockData = {items: [question('q1', 'p1'), result('c1', 'p1')], blocked: 0};
    const tree = mount();
    const all = texts(tree);
    expect(all).toContain('Вопрос q1?');
    expect(all).toContain('Для этого телефона отключено владельцем');
    for (const label of ['Ответить', 'Решу позже', 'Принять', 'Отклонить']) expect(button(tree, label).props.accessibilityState.disabled).toBe(true);
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Ваш ответ' && node.props.editable === false).length).toBeGreaterThan(0);
    expect(button(tree, 'Скрыть старые')).toBeUndefined();
  });
  it('a role without projects gets the page «Нет доступа для этого телефона», with no retry of the call', () => {
    setRole({preset: 'custom', areas: {...PRESET_AREAS.viewer, projects: 'none'}});
    mockData = null;
    const tree = mount();
    expect(texts(tree)).toContain(NO_ACCESS_TITLE);
    expect(button(tree, 'Повторить')).toBeUndefined();
  });
});
