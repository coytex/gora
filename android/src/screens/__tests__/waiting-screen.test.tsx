import React from 'react';
import renderer, {act} from 'react-test-renderer';
import type {WaitingList} from '../../gora/waiting';

const mockApi = {accept: jest.fn(), reject: jest.fn(), resolve: jest.fn(), stubNeed: jest.fn(), rework: jest.fn(), answer: jest.fn(), probeUndo: jest.fn(), reopen: jest.fn()};
let mockData: WaitingList | null = null;
jest.mock('../../api', () => ({invalidate: jest.fn(), useResource: () => ({data: mockData, error: '', loading: false, refreshing: false, reload: jest.fn().mockResolvedValue(undefined)})}));
jest.mock('../../native', () => ({call: jest.fn(), bridge: {}, errorText: String, rpcPath: (n: string) => n}));
jest.mock('../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn()}), useScreenActive: () => true}));
jest.mock('../../tabs', () => ({useTabs: () => ({go: jest.fn()})}));
jest.mock('../../gora/device', () => ({notifications: {status: jest.fn().mockResolvedValue({notifications: true})}}));
jest.mock('../../gora/waiting-native', () => ({waitingNative: {takeOpen: jest.fn().mockResolvedValue(false), onOpen: () => () => undefined, requestNotifications: jest.fn()}}));
jest.mock('../../gora/waiting', () => ({...jest.requireActual('../../gora/waiting'), useWaitingEvents: () => false, get waitingApi() {return mockApi;}, loadPicture: jest.fn().mockResolvedValue(null)}));
jest.mock('../../components/ImageViewer', () => ({ImageViewer: () => null}));
jest.mock('../../components/Skeleton', () => ({CardSkeleton: () => null}));

import {WaitingScreen} from '../WaitingScreen';

// Every tree is unmounted when its test ends: a late state update after the Jest environment is gone would fail the whole run.
const mountedTrees: renderer.ReactTestRenderer[] = [];
const originalCreate = renderer.create;
jest.spyOn(renderer, 'create').mockImplementation((...args: Parameters<typeof originalCreate>) => {const tree = originalCreate(...args); mountedTrees.push(tree); return tree;});
afterEach(() => {act(() => {while (mountedTrees.length) mountedTrees.pop()!.unmount();});});

const base = {projectId: 'p', projectName: 'Сайт', chatId: 'ch', chatName: 'Шапка', createdAt: 1};
const result = (patch: object = {}) => ({kind: 'result', id: 'c1', ...base, summary: 'Поправил шапку', files: 2, added: 5, removed: 1, sizes: ['phone'], shotsAt: 1, shotsFailed: false, state: 'waiting', madeUp: [], madeUpPending: 0, blocks: 0, ...patch});
const mount = () => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(<WaitingScreen/>);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(n => (n.type as unknown) === 'Text').map(n => [n.props.children].flat().join(''));
const button = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(n => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label)[0];

describe('WaitingScreen', () => {
  beforeEach(() => {jest.useFakeTimers(); Object.values(mockApi).forEach(fn => fn.mockReset());});
  afterEach(() => {jest.runOnlyPendingTimers(); jest.useRealTimers();});
  it('says «Ничего не ждёт» when nothing waits', () => {
    mockData = {items: [], blocked: 0};
    expect(texts(mount())).toContain('Ничего не ждёт');
  });
  it('Принять is disabled while made-up items are pending, and the reason is shown', () => {
    mockData = {items: [result({madeUpPending: 1, madeUp: [{key: 'k', kind: 'phone', value: '+7 999', label: 'Телефон', source: 'scanned'}]}) as never], blocked: 0};
    const tree = mount();
    expect(button(tree, 'Принять').props.accessibilityState.disabled).toBe(true);
    expect(texts(tree)).toContain('Принять недоступно, пока не решено придуманное');
    expect(texts(tree)).toContain('Телефон: +7 999');
  });
  it('accept calls the server once and shows the outcome', async () => {
    mockData = {items: [result({blocks: 2}) as never], blocked: 2};
    mockApi.accept.mockResolvedValue({ok: true});
    const tree = mount();
    expect(texts(tree)).toContain('Без вашего решения стоят ещё 2 дела');
    await act(async () => {button(tree, 'Принять').props.onPress();});
    expect(mockApi.accept).toHaveBeenCalledWith('ch');
    // One signal, the toast: no inline «Принято» note and no grey row next to it.
    expect(texts(tree)).not.toContain('Принято');
  });
  it('a refused accept shows a short Russian line', async () => {
    mockData = {items: [result() as never], blocked: 0};
    mockApi.accept.mockResolvedValue({ok: false, text: 'Принимать уже нечего'});
    const tree = mount();
    await act(async () => {button(tree, 'Принять').props.onPress();});
    expect(texts(tree)).toContain('Принимать уже нечего');
  });
  it('question card: answer is disabled while empty, «Решу позже» is available', async () => {
    mockData = {items: [{kind: 'question', id: 'n1', ...base, what: 'Какой телефон на сайте?', placeholder: '+7 000', where: 'шапка', blocks: 0} as never], blocked: 0};
    mockApi.stubNeed.mockResolvedValue({ok: true});
    const tree = mount();
    expect(texts(tree)).toContain('Какой телефон на сайте?');
    expect(button(tree, 'Ответить').props.accessibilityState.disabled).toBe(true);
    await act(async () => {button(tree, 'Решу позже').props.onPress();});
    expect(mockApi.stubNeed).toHaveBeenCalledWith('n1');
    const input = tree.root.findAll(n => n.props.accessibilityLabel === 'Ваш ответ' && n.props.onChangeText)[0];
    act(() => {input.props.onChangeText('8 800');});
    expect(button(tree, 'Ответить').props.accessibilityState.disabled).toBe(false);
  });
});
