import React from 'react';
import renderer, {act} from 'react-test-renderer';

const mockNav = {push: jest.fn(), pop: jest.fn(), pushMany: jest.fn(), popToRoot: jest.fn(), depth: 1, screens: () => [], popTo: () => false};
const mockToast = {show: jest.fn()};
const mockRpc = jest.fn();
let mockResources: Record<string, unknown> = {};
jest.mock('../../../nav', () => ({useNav: () => mockNav, useScreenActive: () => true}));
jest.mock('../../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: (path: string | null) => {
  const procedure = String(path ?? '').split('?')[0];
  return {data: path ? mockResources[procedure] ?? null : null, error: '', loading: false, refreshing: false, reload: jest.fn(), setData: jest.fn(), forbidden: null};
}}));
jest.mock('../../../native', () => ({...jest.requireActual('../../../native'), call: jest.fn(), bridge: {readFormDraft: jest.fn().mockResolvedValue(null), writeFormDraft: jest.fn().mockResolvedValue(undefined), eraseFormDraft: jest.fn().mockResolvedValue(undefined)}}));
jest.mock('../../../gora/session', () => ({useSession: () => ({phase: 'connected', problem: null, busy: false, restoring: false, identity: null, serverLabel: '', enrollmentsCount: 1}), reconnect: jest.fn(), disconnectDevice: jest.fn()}));
jest.mock('../../../components/Toast', () => ({...jest.requireActual('../../../components/Toast'), useToast: () => mockToast}));
jest.mock('../../../gora/settings/rpc', () => ({rpc: (...args: unknown[]) => mockRpc(...args)}));
jest.mock('../../../gora/settings/use-mcp', () => ({useMcpOverview: () => ({phase: 'ready', overview: mockResources['mcp.overview'] ?? {servers: []}, servers: (mockResources['mcp.overview'] as {servers?: unknown[]} | undefined)?.servers ?? [], reload: jest.fn(), refreshing: false, stale: false, error: '', forbidden: null, offline: false, via: 's1', message: ''})}));

import {PluginsScreen} from '../pages/PluginScreens';
import {LimitsScreen} from '../pages/LimitsScreen';
import {EndpointScreen, resetEndpointDraft} from '../pages/EndpointScreen';
import {SkillEditorScreen} from '../pages/SkillEditorScreen';
import {AcpAgentScreen, resetAcpDrafts} from '../pages/AcpScreens';
import {PluginApprovalsSheet} from '../pages/PluginApprovalsSheet';
import {LoginSheet} from '../pages/LoginSheet';
import {loginTargets} from '../../../gora/settings/login';
import {resetAccess, roleFromWhoami, setRole} from '../../../gora/device-access';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
beforeEach(() => {jest.useFakeTimers(); jest.clearAllMocks(); resetAccess(); resetEndpointDraft(); resetAcpDrafts(); mockRpc.mockResolvedValue({}); mockResources = {};});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.useRealTimers();});
const render = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const find = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => typeof node.props.onPress === 'function' && String(node.props.accessibilityLabel ?? '').startsWith(label));
const press = async (tree: renderer.ReactTestRenderer, label: string) => {await act(async () => {find(tree, label)[0].props.onPress();});};
const type = async (tree: renderer.ReactTestRenderer, label: string, text: string) => {await act(async () => {tree.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onChangeText === 'function')[0].props.onChangeText(text);});};
const viewer = () => setRole(roleFromWhoami({role: {preset: 'custom', areas: {chats: 'read', settings: 'read'}}}));
const plugin = (extra: Record<string, unknown> = {}) => ({name: 'git-tools', version: '0.9', source: 'git-tools:m', marketplace: 'm', isDisabled: true, components: {commands: [{name: 'branch'}], skills: [], agents: [], mcpServers: []}, ...extra});

describe('C34 «Плагины»', () => {
  it('a switch writes at once and a failed write puts it back with a toast (no dialog, no undo toast)', async () => {
    mockResources = {'plugins.list': [plugin()]};
    const tree = await render(<PluginsScreen/>);
    const sw = () => tree.root.findAll(node => node.props.accessibilityLabel === 'git-tools: включён' && typeof node.props.onValueChange === 'function')[0];
    expect(sw().props.value).toBe(false);
    await act(async () => {sw().props.onValueChange(true);});
    expect(mockRpc).toHaveBeenCalledWith('claudeSettings.setPluginEnabled', {pluginSource: 'git-tools:m', enabled: true});
    expect(sw().props.value).toBe(true);
    expect(mockToast.show).not.toHaveBeenCalled();
    mockRpc.mockRejectedValueOnce({code: 'RPC_ERROR'});
    await act(async () => {sw().props.onValueChange(false);});
    expect(sw().props.value).toBe(true);
    expect(mockToast.show).toHaveBeenCalledWith(expect.any(String), 'error');
  });
  it('a read-only role sees «Вкл» and «Выкл» instead of switches', async () => {
    viewer();
    mockResources = {'plugins.list': [plugin(), plugin({name: 'docs', source: 'docs:m', isDisabled: false})]};
    const tree = await render(<PluginsScreen/>);
    expect(tree.root.findAll(node => typeof node.props.onValueChange === 'function')).toHaveLength(0);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Выкл', 'Вкл']));
  });
  it('says there are no plugins and that they are installed on the server', async () => {
    mockResources = {'plugins.list': []};
    const tree = await render(<PluginsScreen/>);
    expect(texts(tree)).toContain('Плагинов нет');
    expect(texts(tree).join(' ')).toContain('устанавливаются на сервере');
  });
});

describe('C20 «Лимиты»', () => {
  const overview = {at: Date.now() - 120_000, providers: [
    {key: 'claude:a', family: 'claude', label: 'Claude', account: 'a@b.c', plan: 'max', windows: [{id: 'w', kind: 'session', minutes: 300, usedPercent: 62, resetsAt: Date.now() + 130 * 60_000}, {id: 'x', kind: 'week', minutes: 10080, usedPercent: 100, resetsAt: Date.now() + 3_600_000, scope: 'Opus', exhausted: true}], credits: null, updatedAt: 1, note: null, blockedUntil: null, estimate: null},
    {key: 'k', family: 'kimi', label: 'Kimi', account: null, plan: null, windows: [], credits: null, updatedAt: null, note: 'unsupported', blockedUntil: null, estimate: {tokens5h: 0, tokensDay: 0, tokensWeek: 1_200_000, costUsdWeek: null, runsWeek: 340}},
  ]};
  it('shows each window with its percent and reset, an exhausted one with the time it opens, and Gora’s estimate where the provider gives none', async () => {
    mockResources = {'limits.overview': overview};
    const tree = await render(<LimitsScreen/>);
    const all = texts(tree);
    expect(all).toEqual(expect.arrayContaining(['Claude · a@b.c · Max', 'За 5 часов', '62%', 'Opus за неделю', 'У этого ключа нет данных о лимитах', 'Gora за 7 дней: 1,2 млн токенов, 340 запусков']));
    expect(all.some(text => text.startsWith('сброс через 2 ч'))).toBe(true);
    expect(all.some(text => text.startsWith('Исчерпано до'))).toBe(true);
  });
  it('says what to do when no provider has limits', async () => {
    mockResources = {'limits.overview': {at: 1, providers: []}};
    const tree = await render(<LimitsScreen/>);
    expect(texts(tree)).toContain('Нет провайдеров с лимитами');
    await press(tree, 'Открыть провайдеров');
    expect(mockNav.push).toHaveBeenCalled();
  });
});

describe('C17 эндпоинт', () => {
  it('saves only a valid form, marks a local address and sends the key once', async () => {
    const tree = await render(<EndpointScreen/>);
    const save = () => find(tree, 'Сохранить').filter(node => node.props.accessibilityState?.disabled !== undefined).pop()!;
    expect(save().props.disabled).toBe(true);
    await type(tree, 'Название', 'Qwen');
    await type(tree, 'Адрес', 'http://127.0.0.1:8000/v1');
    await type(tree, 'API-ключ', 'sk-secret-1');
    expect(texts(tree)).toContain('Локальный');
    expect(texts(tree)).toContain('Модель работает на вашем сервере');
    await act(async () => {save().props.onPress();});
    expect(mockRpc).toHaveBeenCalledWith('openaiCompatible.save', {name: 'Qwen', baseUrl: 'http://127.0.0.1:8000/v1', apiKey: 'sk-secret-1', enabled: true});
    expect(mockToast.show).toHaveBeenCalledWith('Эндпоинт добавлен', 'success');
  });
  it('shows a stored key as «Задан» and never as a value; a bad address is explained under the field', async () => {
    const tree = await render(<EndpointScreen endpoint={{id: 'openai:q', name: 'Qwen', baseUrl: 'https://x.invalid/v1', models: ['a'], defaultModel: 'a', enabled: true, hasApiKey: true}}/>);
    expect(texts(tree)).toContain('Задан');
    await type(tree, 'Адрес', 'x.invalid');
    expect(texts(tree).join(' ')).toMatch(/начинаться с https/);
  });
});

describe('C30 редактор навыка', () => {
  it('a plugin’s skill is read-only: the owner is told where to change it and there is no «Сохранить» or delete', async () => {
    const tree = await render(<SkillEditorScreen kind="skill" projects={[]} where={{kind: 'user'}} item={{name: 'brainstorming', description: 'd', source: 'plugin', pluginName: 'superpowers:m', path: '/p', content: 'text'}}/>);
    expect(texts(tree).join(' ')).toContain('Принадлежит плагину superpowers');
    expect(find(tree, 'Сохранить')).toHaveLength(0);
    expect(find(tree, 'Удалить навык')).toHaveLength(0);
  });
  it('creates a skill of the user level with a safe name and the description it needs', async () => {
    const tree = await render(<SkillEditorScreen kind="skill" projects={[]} where={{kind: 'user'}}/>);
    await type(tree, 'Название', 'code-review');
    await type(tree, 'Описание: когда применять', 'Перед слиянием');
    await type(tree, 'Содержимое', '# Проверка');
    await act(async () => {find(tree, 'Сохранить').pop()!.props.onPress();});
    expect(mockRpc).toHaveBeenCalledWith('skills.create', {name: 'code-review', description: 'Перед слиянием', content: '# Проверка', source: 'user'});
  });
  it('refuses a name the server would rewrite', async () => {
    const tree = await render(<SkillEditorScreen kind="skill" projects={[]} where={{kind: 'user'}}/>);
    await type(tree, 'Название', 'Ревью');
    expect(texts(tree).join(' ')).toMatch(/латиница/);
  });
});

describe('C19 агент ACP', () => {
  const agent = {id: 'kimi', providerId: 'acp:kimi', label: 'Kimi', command: 'kimi', args: ['acp'], envKeys: ['KIMI_API_KEY'], model: null, template: 'kimi', enabled: true, installed: true, available: true, detail: null};
  it('shows variables by name as «задано» and saves without touching them (the values are not here)', async () => {
    const tree = await render(<AcpAgentScreen agent={agent}/>);
    expect(texts(tree)).toContain('KIMI_API_KEY = задано');
    await type(tree, 'Название', 'Kimi 2');
    await act(async () => {find(tree, 'Сохранить').pop()!.props.onPress();});
    const [, body] = mockRpc.mock.calls.find(call => call[0] === 'acpAgents.update')!;
    expect(body.id).toBe('kimi');
    expect(body.agent).not.toHaveProperty('env');
    expect(body.agent.label).toBe('Kimi 2');
  });
  it('replacing one variable turns every stored name into a row to fill again and asks a value for each', async () => {
    const tree = await render(<AcpAgentScreen agent={agent}/>);
    await press(tree, 'Заменить');
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Имя переменной 1')).not.toHaveLength(0);
    await act(async () => {find(tree, 'Сохранить').pop()!.props.onPress();});
    expect(texts(tree).join(' ')).toMatch(/значение/);
    expect(mockRpc).not.toHaveBeenCalledWith('acpAgents.update', expect.anything());
  });
});

describe('C27 серверы из плагинов', () => {
  const overview = {servers: [{ref: {engine: 'claude', origin: 'plugin:sp:m', name: 'extra'}, source: 'plugin', transport: 'stdio', status: 'pending', command: '/usr/bin/npx', args: ['-y', '@pkg/server', '--token=sk-live-123456'], awaitingApproval: true}], pendingPluginApprovals: [{source: 'sp:m', name: 'extra'}]};
  it('shows the command, has only «Разрешить» (no refusal exists), and allows by the identifier', async () => {
    const tree = await render(<PluginApprovalsSheet visible overview={overview as never} onClose={jest.fn()} onChanged={jest.fn()}/>);
    expect(texts(tree).some(text => text.includes('запускает `npx -y @pkg/server'))).toBe(true);
    expect(texts(tree).join(' ')).not.toContain('sk-live-123456');
    expect(find(tree, 'Отклонить')).toHaveLength(0);
    expect(find(tree, 'Разрешить все')).toHaveLength(0);
    await press(tree, 'Разрешить');
    expect(mockRpc).toHaveBeenCalledWith('claudeSettings.approvePluginMcpServer', {identifier: 'sp:m:extra'});
    expect(texts(tree)).toContain('Разрешены');
  });
  it('says that everything is decided when nothing is left', async () => {
    const tree = await render(<PluginApprovalsSheet visible overview={{servers: []}} onClose={jest.fn()} onChanged={jest.fn()}/>);
    expect(texts(tree)).toContain('Все серверы из плагинов решены');
  });
});

describe('C16 вход', () => {
  it('shows the host under the button and the code of the browser field for Claude; opens nothing but https', async () => {
    const view = {id: 's', kind: 'claude-login', providerKey: 'claude', title: 't', state: 'running', output: 'Paste code', urls: ['https://claude.ai/oauth/authorize?x=1'], deviceCode: null, error: null, startedAt: 1, finishedAt: null};
    mockRpc.mockImplementation(async (path: string) => path === 'providerConnect.startClaudeLogin' ? view : path === 'providerConnect.getSession' ? view : {});
    const tree = await render(<LoginSheet target={loginTargets.claude()} onClose={jest.fn()} onDone={jest.fn()}/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Откроется claude.ai']));
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Код из браузера')).not.toHaveLength(0);
  });
  it('shows the device code of Codex in groups and no code field', async () => {
    const view = {id: 's', kind: 'codex-device', providerKey: 'codex', title: 't', state: 'running', output: '', urls: ['https://auth.openai.com/codex/device'], deviceCode: 'ABCD-1234', error: null, startedAt: 1, finishedAt: null};
    mockRpc.mockImplementation(async (path: string) => path.startsWith('providerConnect.start') || path === 'providerConnect.getSession' ? view : {});
    const tree = await render(<LoginSheet target={loginTargets.codex()} onClose={jest.fn()} onDone={jest.fn()}/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['ABCD-', '1234', 'Откроется auth.openai.com']));
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Код из браузера')).toHaveLength(0);
  });
  it('an error of the session gives «Попробовать снова» and «Закрыть», never a raw object', async () => {
    mockRpc.mockResolvedValue({id: 's', kind: 'claude-login', providerKey: 'claude', title: 't', state: 'error', output: '', urls: [], deviceCode: null, error: 'exit code 1', startedAt: 1, finishedAt: 2});
    const tree = await render(<LoginSheet target={loginTargets.claude()} onClose={jest.fn()} onDone={jest.fn()}/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['exit code 1']));
    expect(find(tree, 'Попробовать снова')).not.toHaveLength(0);
    expect(find(tree, 'Закрыть')).not.toHaveLength(0);
  });
});
