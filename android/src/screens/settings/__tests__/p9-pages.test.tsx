import React from 'react';
import renderer, {act} from 'react-test-renderer';

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockNav = {push: jest.fn(), pop: jest.fn(), pushMany: jest.fn(), popToRoot: jest.fn(), depth: 1, screens: () => [], popTo: () => false};
const mockToast = {show: jest.fn()};
const mockRpc = jest.fn();
let mockResources: Record<string, any> = {};
const mockPaths: string[] = [];
jest.mock('../../../nav', () => ({useNav: () => mockNav, useScreenActive: () => true}));
jest.mock('../../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: (path: string | null) => {
  const procedure = String(path ?? '').split('?')[0];
  if (path) mockPaths.push(String(path));
  const value = path ? mockResources[procedure] : undefined, failure = value && value.__error;
  return {data: failure || value === undefined ? null : value, error: failure ? 'x' : '', code: failure?.code, forbidden: null, loading: false, refreshing: false, stale: false, reload: jest.fn(), setData: jest.fn()};
}}));
jest.mock('../../../native', () => ({...jest.requireActual('../../../native'), call: jest.fn()}));
jest.mock('../../../gora/session', () => ({useSession: () => ({phase: 'connected', problem: null, busy: false, restoring: false, identity: null, serverLabel: '', enrollmentsCount: 1}), reconnect: jest.fn(), disconnectDevice: jest.fn()}));
jest.mock('../../../components/Toast', () => ({...jest.requireActual('../../../components/Toast'), useToast: () => mockToast}));
jest.mock('../../../gora/settings/rpc', () => ({rpc: (...args: unknown[]) => mockRpc(...args)}));
jest.mock('../../../gora/secure-screen', () => ({useSecureScreen: jest.fn()}));
jest.mock('../../../gora/settings/use-mcp', () => ({useMcpOverview: () => ({phase: 'ready', overview: {servers: []}, servers: [], reload: jest.fn(), refreshing: false, stale: false, error: '', forbidden: null, offline: false, via: 's1', message: ''})}));

import {PluginCatalogScreen} from '../pages/PluginCatalogScreen';
import {PluginScreen, PluginsScreen} from '../pages/PluginScreens';
import {LocalModelsScreen} from '../pages/LocalModelsScreen';
import {ModelsAccountsScreen} from '../pages/ModelsAccountsScreen';
import {resetAccess, roleFromWhoami, setRole} from '../../../gora/device-access';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
beforeEach(() => {jest.useFakeTimers(); jest.clearAllMocks(); act(() => {resetAccess();}); mockRpc.mockResolvedValue({ok: true, started: true}); mockResources = {}; mockPaths.length = 0;});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.useRealTimers();});
const render = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const find = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => typeof node.props.onPress === 'function' && String(node.props.accessibilityLabel ?? '').startsWith(label));
const press = async (tree: renderer.ReactTestRenderer, label: string) => {const target = find(tree, label)[0]; if (!target) throw new Error(`no «${label}»`); await act(async () => {target.props.onPress();});};
const custom = (areas: Record<string, string>) => act(() => {setRole(roleFromWhoami({role: {preset: 'custom', areas}}));});
const viewerRole = () => custom({chats: 'read', settings: 'read'});
const GB = 1024 ** 3;

const entry = (extra: Record<string, any> = {}) => ({id: 'curated:github', name: 'github', descriptionRu: 'Работа с GitHub из чата', descriptionEn: 'GitHub', repo: 'github/github-mcp-server', commit: 'a'.repeat(40), category: 'development', needsKey: true, license: 'MIT',
  contents: {skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 1, variables: ['GITHUB_TOKEN']}, recipes: [{kind: 'mcp', name: 'github', transport: 'stdio', command: 'npx', args: ['-y', 'pkg@1.0.0']}], ...extra});
const catalog = (...entries: any[]) => ({generatedAt: '2026-11-20', items: entries.map(item => ({entry: item}))});

describe('«Каталог плагинов»', () => {
  it('a card has the name, one line, the badges on their own row and what it brings; the catalog is read, not the plugin list alone', async () => {
    mockResources = {'plugins.catalog': catalog(entry()), 'plugins.catalogStatus': {}, 'plugins.list': []};
    const all = texts(await render(<PluginCatalogScreen/>));
    expect(all).toEqual(expect.arrayContaining(['github', 'Работа с GitHub из чата', 'запускает код', 'нужен ключ', 'MCP 1']));
    expect(mockPaths.some(path => path.startsWith('plugins.catalog'))).toBe(true);
  });
  it('a card tap opens the sheet with contents, source and «Установить»; the install asks first and sends only the id', async () => {
    mockResources = {'plugins.catalog': catalog(entry()), 'plugins.catalogStatus': {}, 'plugins.list': []};
    const tree = await render(<PluginCatalogScreen/>);
    await press(tree, 'github. ');
    expect(texts(tree)).toEqual(expect.arrayContaining(['Что внутри', 'Источник', 'github/github-mcp-server · aaaaaaa · MIT', 'Понадобятся значения: GITHUB_TOKEN']));
    await press(tree, 'Установить');
    expect(mockRpc).not.toHaveBeenCalled();
    expect(texts(tree)).toEqual(expect.arrayContaining(['Установить «github»?']));
    expect(texts(tree).join(' ')).toContain('Серверы MCP: npx -y pkg@1.0.0.');
    await act(async () => {jest.advanceTimersByTime(600);});
    await press(tree, 'Установить');
    expect(mockRpc).toHaveBeenCalledWith('plugins.catalogInstall', {id: 'curated:github'});
  });
  it('a removal asks first too and goes by id', async () => {
    mockResources = {'plugins.catalog': catalog(entry()), 'plugins.catalogStatus': {'curated:github': {state: 'installed'}}, 'plugins.list': []};
    const tree = await render(<PluginCatalogScreen/>);
    await press(tree, 'github. '); await press(tree, 'Удалить');
    expect(texts(tree)).toContain('Удалить «github»?'); expect(mockRpc).not.toHaveBeenCalled();
    await act(async () => {jest.advanceTimersByTime(600);}); await press(tree, 'Удалить');
    expect(mockRpc).toHaveBeenCalledWith('plugins.catalogRemove', {id: 'curated:github'});
  });
  it('an install error is our sentence, never the server text', async () => {
    mockResources = {'plugins.catalog': catalog(entry()), 'plugins.catalogStatus': {'curated:github': {state: 'error', error: {code: 'network', detail: 'getaddrinfo ENOTFOUND /srv/secret'}}}, 'plugins.list': []};
    const tree = await render(<PluginCatalogScreen/>); await press(tree, 'github. ');
    expect(texts(tree)).toContain('Нет доступа к сети или к GitHub'); expect(texts(tree).join(' ')).not.toContain('ENOTFOUND');
  });
  it('a role that is not the owner reads the catalog and sees no install button', async () => {
    viewerRole();
    mockResources = {'plugins.catalog': catalog(entry()), 'plugins.catalogStatus': {}, 'plugins.list': []};
    const tree = await render(<PluginCatalogScreen/>); await press(tree, 'github. ');
    expect(find(tree, 'Установить')).toHaveLength(0); expect(texts(tree)).toContain('Ставить и удалять плагины может только владелец');
  });
  it('a server without the catalog says so in one sentence', async () => {
    mockResources = {'plugins.catalog': {__error: {code: 'PROCEDURE_MISSING'}}, 'plugins.catalogStatus': {__error: {code: 'PROCEDURE_MISSING'}}, 'plugins.list': []};
    const all = texts(await render(<PluginCatalogScreen/>));
    expect(all).toContain('Этот сервер ещё не отдаёт каталог плагинов. Обновите Gora на сервере.');
  });
  it('the Плагины page shows the catalog row only where the server has the catalog', async () => {
    mockResources = {'plugins.list': [], 'plugins.catalogStatus': {'claude:a': {state: 'installed'}}};
    expect(texts(await render(<PluginsScreen/>))).toContain('Каталог плагинов');
    mockResources = {'plugins.list': [], 'plugins.catalogStatus': {__error: {code: 'PROCEDURE_MISSING'}}};
    expect(texts(await render(<PluginsScreen/>))).not.toContain('Каталог плагинов');
  });
});

describe('plugin variables', () => {
  const plugin = (extra: Record<string, any> = {}) => ({name: 'docs', version: '1', source: 'docs:m', marketplace: 'm', isDisabled: false, components: {commands: [], skills: [], agents: [], mcpServers: ['docs']}, variables: [{name: 'GITHUB_TOKEN', set: true}, {name: 'LINEAR_API_KEY', set: false}], ...extra});
  it('lists the variables as «Задано» and «Не задано», never a value', async () => {
    mockResources = {'plugins.list': [plugin()]};
    const all = texts(await render(<PluginScreen source="docs:m"/>));
    expect(all).toEqual(expect.arrayContaining(['Значения', 'GITHUB_TOKEN', 'Задано', 'LINEAR_API_KEY', 'Не задано']));
  });
  it('a value goes through a masked field to plugins.setVariable and never into the page', async () => {
    mockResources = {'plugins.list': [plugin()]};
    const tree = await render(<PluginScreen source="docs:m"/>);
    await press(tree, 'LINEAR_API_KEY');
    const field = tree.root.findAll(node => node.props.accessibilityLabel === 'Значение' && typeof node.props.onChangeText === 'function')[0];
    expect(field.props.secureTextEntry).toBe(true);
    await act(async () => {field.props.onChangeText('lin_api_SECRET123');});
    expect(texts(tree).join(' ')).not.toContain('SECRET123');
    await press(tree, 'Сохранить');
    expect(mockRpc).toHaveBeenCalledWith('plugins.setVariable', {source: 'docs:m', name: 'LINEAR_API_KEY', value: 'lin_api_SECRET123'});
  });
  it('clearing a set value asks first', async () => {
    mockResources = {'plugins.list': [plugin()]};
    const tree = await render(<PluginScreen source="docs:m"/>);
    await press(tree, 'GITHUB_TOKEN'); await press(tree, 'Очистить значение');
    await act(async () => {jest.advanceTimersByTime(600);});
    expect(texts(tree)).toContain('Очистить GITHUB_TOKEN?'); expect(mockRpc).not.toHaveBeenCalled();
    await press(tree, 'Очистить');
    expect(mockRpc).toHaveBeenCalledWith('plugins.clearVariable', {source: 'docs:m', name: 'GITHUB_TOKEN'});
  });
  it('a read-only role sees the flags but cannot open them; an old server (no variables) shows no section', async () => {
    viewerRole(); mockResources = {'plugins.list': [plugin()]};
    const tree = await render(<PluginScreen source="docs:m"/>);
    expect(texts(tree)).toContain('Не задано'); expect(find(tree, 'LINEAR_API_KEY')).toHaveLength(0);
    mockResources = {'plugins.list': [plugin({variables: undefined})]};
    expect(texts(await render(<PluginScreen source="docs:m"/>))).not.toContain('Значения');
  });
});

describe('«Локальные модели»', () => {
  const m = (extra: Record<string, any> = {}) => ({id: 'qwen', name: 'Qwen3 Coder', repo: 'a/b', quant: 'Q4_K_M', sizeBytes: 18.6 * GB, contextSize: 32768, status: 'running', error: null, toolCalls: 'works', progress: null, ...extra});
  const models = (...list: any[]) => ({'localModels.list': {models: list}, 'localModels.resources': {ramTotalBytes: 64 * GB, ramAvailableBytes: 31 * GB, diskFreeBytes: 400 * GB, modelsDiskBytes: 50 * GB}});
  it('lists the models with state and size, and the memory line', async () => {
    mockResources = models(m(), m({id: 'lfm', name: 'LFM2', status: 'stopped'}));
    const all = texts(await render(<LocalModelsScreen/>)).join('\n');
    expect(all).toContain('Qwen3 Coder'); expect(all).toContain('Работает · 18,6 ГБ'); expect(all).toContain('Остановлена · 18,6 ГБ'); expect(all).toContain('Память: свободно 31,0 ГБ из 64,0 ГБ');
  });
  it('«Запустить» calls start at once; «Остановить» asks first', async () => {
    mockResources = models(m({status: 'stopped'}));
    const stopped = await render(<LocalModelsScreen/>); await press(stopped, 'Запустить');
    expect(mockRpc).toHaveBeenCalledWith('localModels.start', {id: 'qwen'});
    mockRpc.mockClear(); mockResources = models(m());
    const running = await render(<LocalModelsScreen/>); await press(running, 'Остановить');
    expect(mockRpc).not.toHaveBeenCalled(); expect(texts(running)).toContain('Остановить «Qwen3 Coder»?');
    await act(async () => {jest.advanceTimersByTime(600);}); await act(async () => {find(running, 'Остановить').pop()!.props.onPress();});
    expect(mockRpc).toHaveBeenCalledWith('localModels.stop', {id: 'qwen'});
  });
  it('a model on its way shows progress and offers nothing; a role that cannot write sees no buttons', async () => {
    mockResources = models(m({status: 'downloading', progress: {phase: 'downloading', bytes: 40, total: 100, bytesPerSec: 1, etaSec: 600}}));
    const coming = await render(<LocalModelsScreen/>);
    expect(texts(coming).join('\n')).toContain('Скачивается · 40% · осталось 10 мин'); expect(find(coming, 'Запустить')).toHaveLength(0); expect(find(coming, 'Остановить')).toHaveLength(0);
    viewerRole(); mockResources = models(m());
    expect(find(await render(<LocalModelsScreen/>), 'Остановить')).toHaveLength(0);
  });
  it('a server without localModels: one sentence here, no row in «Модели и аккаунты»', async () => {
    mockResources = {'localModels.list': {__error: {code: 'PROCEDURE_MISSING'}}};
    expect(texts(await render(<LocalModelsScreen/>))).toContain('Этот сервер ещё не умеет запускать локальные модели. Обновите Gora на сервере.');
    const page = await render(<ModelsAccountsScreen/>); expect(texts(page)).not.toContain('Локальные модели');
  });
  it('the row in «Модели и аккаунты» says how many run', async () => {
    mockResources = {...models(m(), m({id: 'b', status: 'stopped'}))};
    const tree = await render(<ModelsAccountsScreen/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Локальные модели', '1 работает из 2']));
  });
});
