import React from 'react';
import renderer, {act} from 'react-test-renderer';

const mockNav = {push: jest.fn(), pop: jest.fn(), pushMany: jest.fn(), popToRoot: jest.fn(), depth: 1, screens: () => [], popTo: () => false};
const mockToast = {show: jest.fn()};
const mockRpc = jest.fn();
const mockSetMode = jest.fn();
const mockSave = jest.fn();
let mockResources: Record<string, unknown> = {};
let mockModels: {state: unknown; catalog: unknown; error: string; loading: boolean} = {state: null, catalog: null, error: '', loading: false};
jest.mock('../../../nav', () => ({useNav: () => mockNav, useScreenActive: () => true}));
jest.mock('../../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: (path: string | null) => {
  const procedure = String(path ?? '').split('?')[0];
  return {data: path ? mockResources[procedure] ?? null : null, error: '', loading: false, refreshing: false, reload: jest.fn(), setData: jest.fn(), forbidden: null};
}}));
jest.mock('../../../native', () => ({...jest.requireActual('../../../native'), call: jest.fn()}));
jest.mock('../../../gora/session', () => ({useSession: () => ({phase: 'connected', problem: null, busy: false, restoring: false, identity: null, serverLabel: '', enrollmentsCount: 1}), reconnect: jest.fn(), disconnectDevice: jest.fn()}));
jest.mock('../../../components/Toast', () => ({...jest.requireActual('../../../components/Toast'), useToast: () => mockToast}));
jest.mock('../../../gora/settings/rpc', () => ({rpc: (...args: unknown[]) => mockRpc(...args)}));
jest.mock('../../../gora/agent-mode', () => ({getAgentMode: () => Promise.resolve('agent'), setAgentMode: (mode: string) => mockSetMode(mode)}));
jest.mock('../ModelsScreen', () => ({ModelPickerScreen: () => null, useModelsData: () => ({...mockModels, load: jest.fn(), setState: jest.fn()})}));
jest.mock('../../../gora/models', () => ({...jest.requireActual('../../../gora/models'), modelsApi: {save: (...args: unknown[]) => mockSave(...args), config: jest.fn(), catalog: jest.fn()}}));

import {BehaviorScreen} from '../pages/BehaviorScreen';
import {ModelsAccountsScreen} from '../pages/ModelsAccountsScreen';
import {resetAccess, roleFromWhoami, setRole} from '../../../gora/device-access';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
beforeEach(() => {jest.useFakeTimers(); jest.clearAllMocks(); resetAccess(); mockRpc.mockResolvedValue({});
  mockResources = {'runs.askUserWait': {mode: 'stop-6h'}, 'projectOrchestrator.concurrency': {limit: 3, default: 3, min: 1, max: 8}, 'claudeSettings.getIncludeCoAuthoredBy': true, 'subagents.catalog': {providers: []}, 'subagents.defaults': null, 'providers.status': {providers: {'claude-code': {available: true}, codex: {available: true}, kimi: {available: false}}}};});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.useRealTimers();});
const render = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const find = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => typeof node.props.onPress === 'function' && String(node.props.accessibilityLabel ?? '').startsWith(label));
const press = (tree: renderer.ReactTestRenderer, label: string) => act(() => {find(tree, label)[0].props.onPress();});
const viewerOfSettings = () => setRole(roleFromWhoami({role: {preset: 'custom', areas: {chats: 'read', settings: 'read'}}}));

describe('C21 «Поведение агентов»', () => {
  it('the number of parallel tasks is written once, 600 ms after the last tap, inside the range of the server', async () => {
    const tree = await render(<BehaviorScreen/>);
    press(tree, 'Больше параллельных задач'); press(tree, 'Больше параллельных задач');
    expect(texts(tree)).toContain('5');
    expect(mockRpc).not.toHaveBeenCalledWith('projectOrchestrator.setConcurrency', expect.anything());
    await act(async () => {jest.advanceTimersByTime(650);});
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith('projectOrchestrator.setConcurrency', {limit: 5});
  });
  it('leaving the page within the 600 ms sends the waiting number at once', async () => {
    const tree = await render(<BehaviorScreen/>);
    press(tree, 'Больше параллельных задач');
    expect(mockRpc).not.toHaveBeenCalledWith('projectOrchestrator.setConcurrency', expect.anything());
    act(() => {mounted.pop()!.unmount();});
    expect(mockRpc).toHaveBeenCalledWith('projectOrchestrator.setConcurrency', {limit: 4});
  });
  it('a failed write puts the number back and says why (never a raw error)', async () => {
    mockRpc.mockRejectedValue({code: 'DEVICE_ROLE_FORBIDDEN', detail: 'area=settings;reason=read-only;role=custom'});
    const tree = await render(<BehaviorScreen/>);
    press(tree, 'Больше параллельных задач');
    await act(async () => {jest.advanceTimersByTime(650);});
    await act(async () => {await Promise.resolve();});
    expect(texts(tree)).toContain('3');
    expect(mockToast.show).toHaveBeenCalledWith('Недостаточно прав: нужно «Настройки» — полный доступ', 'error');
  });
  it('the signature switch writes at once; the mode of new agents stays on the phone and never calls the server', async () => {
    const tree = await render(<BehaviorScreen/>);
    await act(async () => {tree.root.findAll(node => node.props.accessibilityLabel === 'Подпись коммитов' && typeof node.props.onValueChange === 'function')[0].props.onValueChange(false);});
    expect(mockRpc).toHaveBeenCalledWith('claudeSettings.setIncludeCoAuthoredBy', {enabled: false});
    mockRpc.mockClear();
    act(() => {tree.root.findAll(node => node.props.accessibilityLabel === 'План' && typeof node.props.onPress === 'function')[0].props.onPress();});
    expect(mockSetMode).toHaveBeenCalledWith('plan');
    expect(mockRpc).not.toHaveBeenCalled();
  });
  it('a role that may only read sees facts: no stepper, no switch, one line why; the mode still works', async () => {
    viewerOfSettings();
    const tree = await render(<BehaviorScreen/>);
    expect(find(tree, 'Больше параллельных задач')).toHaveLength(0);
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Подпись коммитов' && typeof node.props.onValueChange === 'function')).toHaveLength(0);
    expect(texts(tree)).toEqual(expect.arrayContaining(['3', 'Вкл', 'Только просмотр: менять может роль с правом «Настройки»']));
    expect(find(tree, 'План').length).toBeGreaterThan(0);
  });
});

const choice = {provider: 'claude-code', model: 'claude-opus-4-1', effort: 'deep'};
const voice = {provider: 'claude-code', model: 'claude-sonnet-4-5', effort: 'fast'};
const catalog = {providers: [{id: 'claude-code', label: 'Claude Code', available: true, reason: null, purposes: ['hub', 'tasks', 'voice', 'oneshot'], models: [{id: 'claude-opus-4-1', name: 'Claude Opus 4.1', blurb: '', variants: {}}, {id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', blurb: '', variants: {}}]}]};
const modelsState = {config: {default: choice, purposes: {voice}, revision: 4, updatedAt: 0}, effective: {hub: {choice, source: 'default'}, tasks: {choice, source: 'default'}, voice: {choice: voice, source: 'purpose'}, oneshot: {choice, source: 'default'}}};

describe('C13 «Модели и аккаунты»', () => {
  beforeEach(() => {mockModels = {state: modelsState, catalog, error: '', loading: false}; mockSave.mockResolvedValue(modelsState);});
  it('the default model, four purposes and the providers row, with the sentences of the spec', async () => {
    const all = texts(await render(<ModelsAccountsScreen/>));
    expect(all).toEqual(expect.arrayContaining(['По умолчанию', 'Для отдельных случаев', 'Ассистент', 'Новые задачи в проектах', 'Голосовой режим', 'Аналитика и советы', 'Провайдеры и входы', 'Claude, Codex подключены · Kimi не подключён', 'Этой моделью работает всё, для чего ниже не выбрано своё.']));
  });
  it('«Сбросить» writes the reset at once and answers «Как по умолчанию»', async () => {
    const tree = await render(<ModelsAccountsScreen/>);
    await act(async () => {find(tree, 'Голосовой режим: как по умолчанию')[0].props.onPress();});
    expect(mockSave).toHaveBeenCalledWith({purposes: {voice: null}}, 4);
    expect(mockToast.show).toHaveBeenCalledWith('Как по умолчанию', 'success');
  });
  it('a row opens the picker of the chat (the same component), with the purpose', async () => {
    const tree = await render(<ModelsAccountsScreen/>);
    press(tree, 'Ассистент');
    expect(mockNav.push).toHaveBeenCalledTimes(1);
    expect((mockNav.push.mock.calls[0][0] as React.ReactElement<{purpose: string}>).props.purpose).toBe('hub');
  });
  it('a role that may not write sees the choices as facts: no reset, no picker', async () => {
    viewerOfSettings();
    const tree = await render(<ModelsAccountsScreen/>);
    expect(find(tree, 'Голосовой режим: как по умолчанию')).toHaveLength(0);
    expect(find(tree, 'Ассистент')).toHaveLength(0);
    expect(texts(tree)).toContain('Только просмотр: менять может роль с правом «Настройки»');
  });
  it('nothing connected: «Нет подключённых моделей» with the button to the providers', async () => {
    mockResources['providers.status'] = {providers: {'claude-code': {available: false}, codex: {available: false}}};
    const tree = await render(<ModelsAccountsScreen/>);
    expect(texts(tree)).toContain('Нет подключённых моделей');
    expect(find(tree, 'Открыть провайдеров').length).toBeGreaterThan(0);
  });
});
