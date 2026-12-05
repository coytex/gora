import React from 'react';
import {PixelRatio, StyleSheet} from 'react-native';
import renderer, {act} from 'react-test-renderer';

const mockToast = {show: jest.fn()};
const mockPush = jest.fn(), mockPop = jest.fn();
let mockData: Record<string, unknown> = {};
let mockResource: Record<string, Partial<{error: string; code: string; loading: boolean; forbidden: unknown}>> = {};
let mockTyping = false;
const mockCall = jest.fn();
const mockBridge = {previewProxyOpen: jest.fn(), previewProxyClose: jest.fn(), previewClearData: jest.fn(), previewSnapshot: jest.fn(), setOrientationMode: jest.fn(), setImmersive: jest.fn(), readFormDraft: jest.fn(), writeFormDraft: jest.fn(), on: jest.fn()};
const windows: Array<{props: Record<string, any>; handle: Record<string, jest.Mock>}> = [];
jest.mock('../../../api', () => ({
  invalidate: jest.fn(), useInvalidation: jest.fn(),
  useResource: (path: string | null) => {
    const name = path ? path.split('?')[0] : '';
    const extra = mockResource[path ?? ''] ?? mockResource[name] ?? {};
    const key = path && path in mockData ? path : name;
    return {data: name && key in mockData ? mockData[key] : null, error: '', loading: false, refreshing: false, stale: false, status: 0, code: '', forbidden: null, reload: jest.fn().mockResolvedValue(undefined), setData: jest.fn(), ...extra};
  },
}));
jest.mock('../../../native', () => ({...jest.requireActual('../../../native'), call: (...args: unknown[]) => mockCall(...args), bridge: new Proxy({}, {get: (_target, key) => (mockBridge as Record<string | symbol, unknown>)[key]}), Native: {copyText: jest.fn(), share: jest.fn()}}));
jest.mock('../../../nav', () => ({useNav: () => ({push: mockPush, pop: mockPop, depth: 2}), useScreenActive: () => true}));
jest.mock('../../../keyboard', () => ({useKeyboardVisible: () => mockTyping}));
jest.mock('../../../components/Toast', () => ({...jest.requireActual('../../../components/Toast'), useToast: () => mockToast}));
jest.mock('../PreviewWindow', () => {
  const R = jest.requireActual('react');
  const {Text: T} = jest.requireActual('react-native');
  return {PreviewWindow: R.forwardRef((props: Record<string, any>, ref: React.Ref<unknown>) => {
    const handle = R.useRef({goBack: jest.fn(), reload: jest.fn(), stop: jest.fn(), load: jest.fn(), clearCache: jest.fn()}).current;
    R.useImperativeHandle(ref, () => handle, []);
    windows.push({props, handle});
    return <T>{`window:${props.port}:${props.size}${props.landscape ? ':turned' : ''}`}</T>;
  })};
});

import {PreviewPane, NO_SITE, NOT_STARTED, DOWNLOAD_BLOCKED} from '../PreviewPane';
import {PreviewFullscreenContext} from '../../../gora/preview-fullscreen';
import {PRESET_AREAS, resetAccess, setRole} from '../../../gora/device-access';
import {ApiError} from '../../../gora/contracts/errors';
import {forgetPreviews} from '../../../gora/preview';
import {resetCapabilities} from '../../../gora/capabilities';
import {dispatchBack, resetBack} from '../../../gora/back';
import {peekChatHandoff, resetChatHandoffs} from '../../../gora/chat-handoff';

/* eslint-disable @typescript-eslint/no-explicit-any */
(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const BASE = 'http://p-abcdefghijklmnopqrstuvwxyz.localhost:41234';
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); resetAccess(); resetBack(); forgetPreviews(); resetCapabilities(); mockData = {}; mockResource = {}; mockTyping = false; windows.length = 0;});
let mockFontScale = 1;
beforeEach(() => {
  mockFontScale = 1; jest.spyOn(PixelRatio, 'getFontScale').mockImplementation(() => mockFontScale);
  mockToast.show.mockReset(); mockPush.mockReset(); mockPop.mockReset(); mockCall.mockReset(); mockCall.mockResolvedValue(null);
  Object.values(mockBridge).forEach(fn => fn.mockReset());
  mockBridge.previewProxyOpen.mockResolvedValue({base: BASE}); mockBridge.previewProxyClose.mockResolvedValue(undefined); mockBridge.previewClearData.mockResolvedValue(undefined);
  mockBridge.setOrientationMode.mockResolvedValue(undefined); mockBridge.setImmersive.mockResolvedValue(undefined); mockBridge.readFormDraft.mockResolvedValue(null); mockBridge.writeFormDraft.mockResolvedValue(undefined);
  mockBridge.on.mockReturnValue(() => {});
});
const render = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); await act(async () => {await Promise.resolve();}); return tree;};
const flat = (node: unknown): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(flat).join('') : node && typeof node === 'object' && 'props' in node ? flat((node as {props: {children?: unknown}}).props.children) : '';
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => flat(node.props.children));
const has = (tree: renderer.ReactTestRenderer, word: string) => texts(tree).some(text => text.includes(word));
const pressable = (tree: renderer.ReactTestRenderer, label: string, role = 'button') => tree.root.findAll(node => node.props.accessibilityRole === role && typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.startsWith(label) && typeof node.props.onPress === 'function')[0];
const press = async (tree: renderer.ReactTestRenderer, label: string, role = 'button') => {const target = pressable(tree, label, role); if (!target) throw new Error(`no ${role} ${label}: ${texts(tree).join(' | ')}`); await act(async () => {target.props.onPress();});};
const lastPress = async (tree: renderer.ReactTestRenderer, label: string) => {const all = tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label && typeof node.props.onPress === 'function'); await act(async () => {all[all.length - 1].props.onPress();});};
const disabled = (tree: renderer.ReactTestRenderer, label: string) => !!pressable(tree, label)?.props.accessibilityState?.disabled;
const calls = (name: string) => mockCall.mock.calls.filter(args => args[0] === name);
const as = (role: Parameters<typeof setRole>[0]) => {act(() => {setRole(role);});};
const owner = () => as({preset: 'owner', areas: PRESET_AREAS.owner});
const viewer = () => as({preset: 'viewer', areas: PRESET_AREAS.viewer});

const RUNNING = {projectId: 'p1', phase: 'running', steps: [], port: 5173, previewPath: '/preview/5173/', failure: null, nothing: null, stoppedReason: null, logTail: ['> vite', 'ready in 312 ms'], trusted: true, aiAvailable: true, aiTried: false, aiRunning: false};
const PORTS = {projectId: 'p1', supported: true, ports: [{port: 5173, detected: true, manual: false, listening: true, label: 'vite'}, {port: 3000, detected: true, manual: false, listening: true, label: null}, {port: 8080, detected: false, manual: true, listening: false, label: null}]};
const STATUS_PATH = 'preview.runnerStatus?{"projectId":"p1","viewing":true}';
const card = (id: string, chatId: string, extra: Record<string, unknown> = {}) => ({id, chatId, chatName: `Задача ${id}`, projectId: 'p1', createdAt: Date.now(), summary: '', files: 3, added: 42, removed: 7, state: 'waiting', sizes: [], overlaps: [], shotsAt: 0, shotsFailed: false, retaking: false, madeUp: [], madeUpPending: 0, ...extra});
const VERSION = {state: 'version', hasCopy: true, added: 42, removed: 7, files: 3, behind: 0, mainBranch: 'main', fingerprint: 'f1', working: false};
const paneProps = {projectId: 'p1', name: 'Сайт студии', path: '/srv/site', chatId: 'chat1', subChatId: 'sub1', active: true, go: jest.fn(), refreshWorkspace: jest.fn(), openResults: jest.fn()};
const pane = async (status: unknown = RUNNING, extra: Record<string, unknown> = {}, ports: unknown = PORTS) => {mockData['preview.runnerStatus'] = status; mockData['preview.ports'] = ports; return render(<PreviewPane {...paneProps} {...extra}/>);};
const withCopy = (count = 1, info: Record<string, unknown> = {}) => {
  mockData['results.list'] = {cards: [card('card2', 'ch-r2'), card('card4', 'ch-r4', {madeUpPending: 0})].slice(0, count), live: [], questions: []};
  mockData['previewVersion.status'] = {...VERSION, ...info};
  mockData['preview.runnerStatus?{"chatId":"ch-r2","viewing":true}'] = {...RUNNING, port: 5301, previewPath: '/preview/5301/'};
  mockData['preview.runnerStatus?{"chatId":"ch-r4","viewing":true}'] = {...RUNNING, port: 5302, previewPath: '/preview/5302/'};
};
const mainWindow = () => windows.filter(item => item.props.port === 5173).pop();

describe('B05 Превью: the window and the address bar', () => {
  it('opens the port of the running site in the window, at the origin of the proxy; the chip and the path say where it is', async () => {
    owner();
    const tree = await pane();
    expect(mockBridge.previewProxyOpen).toHaveBeenCalled();
    const win = mainWindow()!;
    expect(win.props.base).toBe(BASE); expect(win.props.port).toBe(5173); expect(win.props.size).toBe('phone');
    expect(has(tree, ':5173')).toBe(true); expect(has(tree, '/')).toBe(true);
    expect(pressable(tree, 'Состояние сайта: порт 5173')).toBeTruthy();
    // the token never reaches JS: nothing the pane holds or passes names one
    expect(JSON.stringify(win.props)).not.toMatch(/token|Bearer|Authorization/i);
  });
  it('closes the proxy when the pane goes away (leaving the project)', async () => {
    owner();
    await pane();
    act(() => {mounted.pop()!.unmount();});
    expect(mockBridge.previewProxyClose).toHaveBeenCalled();
  });
  it('a tap on the path edits it; another host is refused with one line, a path goes to the window', async () => {
    owner();
    const tree = await pane();
    await press(tree, 'Адрес страницы');
    const input = () => tree.root.findByProps({accessibilityLabel: 'Адрес страницы'});
    await act(async () => {input().props.onChangeText('https://example.com/');});
    await act(async () => {input().props.onSubmitEditing();});
    expect(has(tree, 'Только страницы этого сайта')).toBe(true);
    expect(mainWindow()!.handle.load).not.toHaveBeenCalled();
    await act(async () => {input().props.onChangeText('/pricing');});
    await act(async () => {input().props.onSubmitEditing();});
    expect(mainWindow()!.handle.load).toHaveBeenCalledWith('http://p5173-abcdefghijklmnopqrstuvwxyz.localhost:41234/pricing');
    expect(has(tree, 'Только страницы этого сайта')).toBe(false);
  });
  it('refresh reloads the window; the size sheet changes the window and turning is not offered for a laptop', async () => {
    owner();
    const tree = await pane();
    await press(tree, 'Обновить');
    expect(mainWindow()!.handle.reload).toHaveBeenCalled();
    await press(tree, 'Размер окна: Телефон');
    expect(has(tree, 'Планшет')).toBe(true);
    await lastPress(tree, 'Планшет');
    expect(mainWindow()!.props.size).toBe('tablet');
    await press(tree, 'Размер окна: Планшет');
    await lastPress(tree, 'Повернуть');
    expect(mainWindow()!.props.landscape).toBe(true);
    await press(tree, 'Размер окна: Планшет');
    await lastPress(tree, 'Ноутбук');
    expect(mainWindow()!.props.size).toBe('laptop'); expect(mainWindow()!.props.landscape).toBe(false);
    await press(tree, 'Размер окна: Ноутбук');
    expect(has(tree, 'Для ноутбука не нужно')).toBe(true);
  });
  it('a link to another site is not loaded: «Внешняя ссылка» with «Открыть в браузере»; a loopback address gets no button', async () => {
    owner();
    await pane();
    act(() => {mainWindow()!.props.onExternal('https://example.com/docs');});
    expect(mockToast.show).toHaveBeenCalledWith('Внешняя ссылка', 'info', expect.objectContaining({label: 'Открыть в браузере'}));
    mockToast.show.mockClear();
    act(() => {mainWindow()!.props.onExternal('http://p5173-zzzzzzzzzzzzzzzzzzzzzzzzzz.localhost:41234/');});
    expect(mockToast.show).toHaveBeenCalledWith('Внешняя ссылка', 'info', undefined);
  });
  it('says «Скачивание в превью не поддерживается» when the app reports a blocked download', async () => {
    owner();
    let handler: (payload: unknown) => void = () => {};
    mockBridge.on.mockImplementation((_event: string, listener: (payload: unknown) => void) => {handler = listener; return () => {};});
    await pane();
    act(() => handler({kind: 'download'}));
    expect(mockToast.show).toHaveBeenCalledWith(DOWNLOAD_BLOCKED, 'info');
  });
  it('Back goes through the pages of the site while there are some, then lets the project take it', async () => {
    owner();
    await pane();
    expect(dispatchBack(false)).toBe(false);
    act(() => {mainWindow()!.props.onState({url: 'http://p5173-abcdefghijklmnopqrstuvwxyz.localhost:41234/a', canGoBack: true, loading: false});});
    expect(dispatchBack(false)).toBe(true);
    expect(mainWindow()!.handle.goBack).toHaveBeenCalled();
    act(() => {mainWindow()!.props.onState({url: 'http://p5173-abcdefghijklmnopqrstuvwxyz.localhost:41234/', canGoBack: false, loading: false});});
    expect(dispatchBack(false)).toBe(false);
  });
  it('the menu: no-cache refresh, clearing the site data behind a dialog with a verb, full screen as a page', async () => {
    owner();
    const tree = await pane();
    await press(tree, 'Ещё');
    expect(texts(tree)).toEqual(expect.arrayContaining(['Обновить без кэша', 'Очистить данные сайта', 'На весь экран']));
    await lastPress(tree, 'Обновить без кэша');
    expect(mainWindow()!.handle.clearCache).toHaveBeenCalled();
    await press(tree, 'Ещё');
    await lastPress(tree, 'Очистить данные сайта');
    await act(async () => {await new Promise(resolve => setTimeout(resolve, 300));});
    expect(mockBridge.previewClearData).not.toHaveBeenCalled();
    await lastPress(tree, 'Очистить');
    expect(mockBridge.previewClearData).toHaveBeenCalled();
    await press(tree, 'Ещё');
    await lastPress(tree, 'На весь экран');
    expect(mockPush).not.toHaveBeenCalled(); expect(texts(tree)).toContain('Свернуть');
  });
  it('«Снимок» takes a picture of the window, hands it to the composer of «Чат» and switches to it; a failure is a toast', async () => {
    owner(); resetChatHandoffs(); paneProps.go.mockReset();
    mockBridge.previewSnapshot.mockResolvedValueOnce({id: 'snap1', name: 'Preview_1.png', size: 2048, mime: 'image/png'});
    const tree = await pane();
    await press(tree, 'Ещё');
    expect(texts(tree)).toEqual(expect.arrayContaining(['Обновить без кэша', 'Снимок', 'Очистить данные сайта']));
    await lastPress(tree, 'Снимок');
    expect(mockBridge.previewSnapshot).toHaveBeenCalledTimes(1);
    expect(peekChatHandoff('chat1')).toMatchObject({text: '', picked: [{id: 'snap1', mime: 'image/png'}]});
    expect(paneProps.go).toHaveBeenCalledWith('chat');
    resetChatHandoffs(); paneProps.go.mockReset();
    mockBridge.previewSnapshot.mockRejectedValueOnce(Object.assign(new Error('x'), {code: 'PREVIEW_NO_PAGE'}));
    await press(tree, 'Ещё');
    await lastPress(tree, 'Снимок');
    expect(mockToast.show).toHaveBeenCalledWith('Не удалось сделать снимок', 'error');
    expect(peekChatHandoff('chat1')).toBeNull(); expect(paneProps.go).not.toHaveBeenCalled();
  });
  it('a site that scrolls down folds the project header away, up (or a tap on the address bar) brings it back', async () => {
    owner();
    const onChrome = jest.fn();
    const tree = await pane(RUNNING, {onChrome});
    onChrome.mockClear();
    act(() => {mainWindow()!.props.onScroll('down');});
    expect(onChrome).toHaveBeenLastCalledWith(false);
    act(() => {mainWindow()!.props.onScroll('up');});
    expect(onChrome).toHaveBeenLastCalledWith(true);
    act(() => {mainWindow()!.props.onScroll('down');});
    await press(tree, 'Адрес страницы');
    expect(onChrome).toHaveBeenLastCalledWith(true);
    act(() => {mounted.pop()!.unmount();});
    expect(onChrome).toHaveBeenLastCalledWith(true);
  });
  it('the proxy stays open while another project\'s pane is still mounted and closes with the last one', async () => {
    owner();
    await pane();
    const second = await render(<PreviewPane {...paneProps} projectId="p2"/>);
    mockBridge.previewProxyClose.mockClear();
    act(() => {second.unmount(); mounted.splice(mounted.indexOf(second), 1);});
    expect(mockBridge.previewProxyClose).not.toHaveBeenCalled();
    act(() => {mounted.pop()!.unmount();});
    expect(mockBridge.previewProxyClose).toHaveBeenCalledTimes(1);
  });
  it('the rows of the menu are off, with a reason, until a site is open', async () => {
    owner();
    const tree = await pane({...RUNNING, phase: 'stopped', port: null}, {}, {...PORTS, ports: []});
    await press(tree, 'Ещё');
    expect(has(tree, 'Сайт ещё не открыт')).toBe(true);
  });
});

describe('B05 states', () => {
  it('not started: «Запустить» starts the runner in Russian; an untrusted recipe asks «Доверять и запустить»', async () => {
    owner();
    let tree = await pane({...RUNNING, phase: 'stopped', port: null, previewPath: null}, {}, {...PORTS, ports: []});
    expect(has(tree, NOT_STARTED.title)).toBe(true); expect(has(tree, 'Не запущен')).toBe(true);
    await press(tree, 'Запустить');
    expect(calls('preview.runnerStart')[0].slice(0, 3)).toEqual(['preview.runnerStart', {projectId: 'p1', locale: 'ru'}, true]);
    act(() => {mounted.pop()!.unmount();});
    tree = await pane({...RUNNING, phase: 'stopped', port: null, trusted: false}, {}, {...PORTS, ports: []});
    expect(has(tree, 'Запуск выполнит команды, описанные в проекте.')).toBe(true);
    await press(tree, 'Доверять и запустить');
    expect(calls('preview.runnerStart')[1][1]).toEqual({projectId: 'p1', locale: 'ru', trust: true});
  });
  it('starting: the step in words and «Подробнее» to the sheet', async () => {
    owner();
    const tree = await pane({...RUNNING, phase: 'installing', port: null, steps: [{code: 'detect', state: 'done'}, {code: 'install', params: {manager: 'npm'}, state: 'active'}]}, {}, {...PORTS, ports: []});
    expect(has(tree, 'Ставлю зависимости (npm)…')).toBe(true);
    await press(tree, 'Подробнее');
    expect(has(tree, 'Запуск сайта')).toBe(true);
  });
  it('failed: the first line, «Попросить ИИ» and «Журнал»; asking says «ИИ разбирается…»', async () => {
    owner();
    const tree = await pane({...RUNNING, phase: 'failed', port: null, failure: {code: 'crashed', message: 'exit 1'}}, {}, {...PORTS, ports: []});
    expect(has(tree, 'Не удалось запустить сайт')).toBe(true); expect(has(tree, 'Приложение закрылось сразу после запуска.')).toBe(true); expect(has(tree, 'exit 1')).toBe(false);
    expect(pressable(tree, 'Журнал')).toBeTruthy();
    await press(tree, 'Попросить ИИ');
    expect(calls('preview.runnerAskAi')[0][1]).toEqual({projectId: 'p1', locale: 'ru'});
    expect(has(tree, 'ИИ разбирается…')).toBe(true);
  });
  it('no site: the line, the reason and «Попросить ИИ настроить запуск»; a reader gets «Этот телефон только читает»', async () => {
    owner();
    let tree = await pane({...RUNNING, phase: 'nothing', port: null, nothing: {reason: 'library'}}, {}, {...PORTS, ports: []});
    expect(has(tree, NO_SITE.title)).toBe(true); expect(has(tree, 'Это библиотека без веб-интерфейса.')).toBe(true);
    await press(tree, NO_SITE.action);
    expect(calls('preview.runnerAskAi')).toHaveLength(1);
    act(() => {mounted.pop()!.unmount();});
    viewer();
    tree = await pane({...RUNNING, phase: 'nothing', port: null, nothing: {reason: 'library'}}, {}, {...PORTS, ports: []});
    expect(has(tree, 'Этот телефон только читает')).toBe(true); expect(pressable(tree, NO_SITE.action)).toBeUndefined();
  });
  it('a reader whose server does not give the runner (S2) still opens a port the project listens on, and cannot start anything', async () => {
    viewer();
    mockData['preview.ports'] = PORTS; mockResource['preview.runnerStatus'] = {error: 'x', code: 'DEVICE_ROLE_FORBIDDEN', forbidden: {area: 'projects', reason: 'access', role: 'viewer'}};
    const tree = await render(<PreviewPane {...paneProps}/>);
    expect(mainWindow()?.props.port).toBe(5173);
    expect(has(tree, 'Ошибка')).toBe(false);
  });
  it('a reader whose server gives no runner and no port sees the calm «Сайт не запущен», no button', async () => {
    viewer();
    mockData['preview.ports'] = {...PORTS, ports: []}; mockResource['preview.runnerStatus'] = {error: 'x', code: 'DEVICE_ROLE_FORBIDDEN', forbidden: {area: 'projects', reason: 'access', role: 'viewer'}};
    const tree = await render(<PreviewPane {...paneProps}/>);
    expect(has(tree, NOT_STARTED.title)).toBe(true); expect(has(tree, 'Этот телефон только читает')).toBe(true); expect(pressable(tree, 'Запустить')).toBeUndefined();
  });
  it('a request error: «Не удалось открыть превью» and «Повторить»; no raw error text; offline says «Нет связи»', async () => {
    owner();
    mockResource['preview.runnerStatus'] = {error: 'Ошибка запроса', code: 'RPC_ERROR'};
    let tree = await render(<PreviewPane {...paneProps}/>);
    expect(has(tree, 'Не удалось открыть превью')).toBe(true); expect(pressable(tree, 'Повторить')).toBeTruthy();
    act(() => {mounted.pop()!.unmount();});
    mockResource['preview.runnerStatus'] = {error: 'x', code: 'NETWORK_UNCERTAIN'};
    tree = await render(<PreviewPane {...paneProps}/>);
    expect(has(tree, 'Нет связи с сервером')).toBe(true);
  });
  it('the run sheet says it plainly when the state cannot be read and offers «Повторить»; offline it names the missing link and does not open the log', async () => {
    owner();
    mockResource['preview.runnerStatus'] = {error: 'x', code: 'NETWORK_UNCERTAIN'};
    const tree = await render(<PreviewPane {...paneProps}/>);
    const retries = () => tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Повторить' && typeof node.props.onPress === 'function').length;
    const before = retries();
    await press(tree, 'Состояние сайта');
    expect(has(tree, 'Нет связи')).toBe(true);
    expect(retries()).toBe(before + 1);
    mockToast.show.mockClear();
    await press(tree, 'Показать журнал');
    expect(mockToast.show).toHaveBeenCalledWith('Нет связи', 'error');
  });
  it('a server that does not have the procedure shows the same calm error, never a crash', async () => {
    owner();
    mockResource['preview.runnerStatus'] = {error: 'x', code: 'PROCEDURE_MISSING'};
    const tree = await render(<PreviewPane {...paneProps}/>);
    expect(has(tree, 'Не удалось открыть превью')).toBe(true);
  });
  it('the proxy could not start: a line by the code and «Повторить», no window', async () => {
    owner();
    mockBridge.previewProxyOpen.mockRejectedValue(new ApiError('TUNNEL_CLOSED', 'previewProxyOpen'));
    const tree = await pane();
    expect(has(tree, 'Превью недоступно')).toBe(true); expect(has(tree, 'Нет связи с сервером.')).toBe(true); expect(windows).toHaveLength(0);
    mockBridge.previewProxyOpen.mockResolvedValue({base: BASE});
    await press(tree, 'Повторить');
    expect(mainWindow()?.props.base).toBe(BASE);
  });
  it('a locked app is said calmly', async () => {
    owner();
    mockBridge.previewProxyOpen.mockRejectedValue(new ApiError('LOCKED', 'previewProxyOpen'));
    const tree = await pane();
    expect(has(tree, 'Приложение заблокировано.')).toBe(true);
  });
  it('a role without projects gets the page «Нет доступа»', async () => {
    as({preset: 'custom', areas: {...PRESET_AREAS.owner, projects: 'none'}});
    const tree = await pane();
    expect(has(tree, 'Нет доступа для этого телефона')).toBe(true); expect(mockBridge.previewProxyOpen).not.toHaveBeenCalled();
  });
});

const OWNED = {projectId: 'p1', supported: true, ports: [
  {port: 3000, detected: true, manual: false, listening: true, label: 'node', owner: {kind: 'main'}, role: 'api'},
  {port: 5385, detected: true, manual: false, listening: true, label: 'node vite', owner: {kind: 'chat', chatId: 'ch-r2', title: 'Корзина и оформление', createdAt: 200}, role: 'web'},
  {port: 20001, detected: true, manual: false, listening: true, label: 'node vite', owner: {kind: 'chat', chatId: 'ch-old', title: 'Витрина', createdAt: 100}, role: 'web'},
  {port: 6385, detected: true, manual: false, listening: true, label: 'node', owner: {kind: 'chat', chatId: 'ch-old', title: 'Витрина', createdAt: 100}, role: 'api'},
]};
const STOPPED = {...RUNNING, phase: 'stopped', port: null};
describe('the port list says whose every port is, and «Было» never stays blank', () => {
  it('a sheet row is the main site or the task\'s title with its port; backends are folded under «Служебные»', async () => {
    owner();
    const tree = await pane(STOPPED, {}, OWNED);
    await press(tree, 'Состояние сайта'); await press(tree, 'Порт,');
    expect(texts(tree)).toEqual(expect.arrayContaining(['Корзина и оформление', 'Витрина', 'Служебные: 2']));
    expect(texts(tree)).not.toContain('найден у проекта'); expect(pressable(tree, 'Основной сайт, порт 3000')).toBeUndefined();
    await press(tree, 'Служебные');
    expect(pressable(tree, 'Основной сайт, порт 3000, служебный')).toBeTruthy();
  });
  it('the main site does not open a backend or a task\'s copy by itself: it says «Не запущен»', async () => {
    owner();
    const tree = await pane(STOPPED, {}, OWNED);
    expect(windows.length).toBe(0); expect(has(tree, NOT_STARTED.title)).toBe(true);
  });
  it('a task\'s window opens its own page from the ports when its runner is off', async () => {
    owner(); withCopy(1);
    mockData['preview.runnerStatus?{"chatId":"ch-r2","viewing":true}'] = {...STOPPED};
    await pane(STOPPED, {}, OWNED);
    expect(windows.some(item => item.props.port === 5385)).toBe(true);
  });
  it('«Было» with the main site off: the reason, the saved picture and «Запустить основной сайт»; never an empty window', async () => {
    owner(); withCopy(1, {});
    mockData['results.list'] = {cards: [card('card2', 'ch-r2', {sizes: ['phone'], shotsAt: 5})], live: [], questions: []};
    mockCall.mockImplementation(async (path: string) => path === 'results.picture' ? {url: 'data:image/png;base64,AAAA'} : null);
    const tree = await pane(STOPPED, {}, OWNED);
    await press(tree, 'Было', 'tab');
    expect(tree.root.findAll(node => node.props.testID === 'before-fallback').length).toBeGreaterThan(0);
    expect(has(tree, 'Основной сайт не запущен')).toBe(true); expect(has(tree, 'Ниже снимок до правок')).toBe(true);
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Снимок до правок').length).toBeGreaterThan(0);
    expect(calls('results.picture')[0][1]).toMatchObject({cardId: 'card2', kind: 'before'});
    await press(tree, 'Запустить основной сайт');
    expect(calls('preview.runnerStart')[0][1]).toMatchObject({projectId: 'p1'});
    expect(calls('preview.runnerStart')[0][1].chatId).toBeUndefined();
  });
  it('«Было» with the main site running shows its window, not the fallback', async () => {
    owner(); withCopy(1);
    const tree = await pane();
    await press(tree, 'Было', 'tab');
    expect(tree.root.findAll(node => node.props.testID === 'before-fallback').length).toBe(0);
    expect(windows.some(item => item.props.port === 5173)).toBe(true);
  });
});

describe('B06 Запуск сайта', () => {
  const open = async (tree: renderer.ReactTestRenderer) => press(tree, 'Состояние сайта');
  it('says the status once, lists the port and offers «Перезапустить» and «Остановить» for a running site', async () => {
    owner();
    const tree = await pane();
    await open(tree);
    expect(has(tree, 'Запуск сайта')).toBe(true); expect(has(tree, ':5173 · работает')).toBe(true);
    expect(pressable(tree, 'Перезапустить')).toBeTruthy(); expect(pressable(tree, 'Остановить')).toBeTruthy();
    await press(tree, 'Остановить');
    expect(calls('preview.runnerStop')[0].slice(0, 3)).toEqual(['preview.runnerStop', {projectId: 'p1'}, true]);
    await press(tree, 'Перезапустить');
    expect(calls('preview.runnerRestart')).toHaveLength(1);
  });
  it('the port row opens the list: a pick switches the window to that port and starts at «/»', async () => {
    owner();
    const tree = await pane();
    await open(tree);
    await press(tree, 'Порт,');
    expect(texts(tree)).toEqual(expect.arrayContaining([':3000', 'найден у проекта', ':8080', 'добавлен вами']));
    await press(tree, 'Порт :3000');
    expect(mainWindow()).toBeTruthy();
    expect(windows.some(item => item.props.port === 3000)).toBe(true);
  });
  it('adds a port: digits only, a clear line for a wrong one, the server\'s refusals in the spec\'s words', async () => {
    owner();
    const tree = await pane();
    await open(tree); await press(tree, 'Порт,');
    const field = () => tree.root.findByProps({accessibilityLabel: 'Порт', keyboardType: 'number-pad'});
    await act(async () => {field().props.onChangeText('99999');});
    await press(tree, 'Добавить');
    expect(has(tree, 'Нет такого порта')).toBe(true);
    await act(async () => {field().props.onChangeText('4000');});
    mockCall.mockRejectedValueOnce(Object.assign(new Error('Порт 4000 занят самим Gora'), {code: 'RPC_ERROR'}));
    await press(tree, 'Добавить');
    expect(has(tree, 'Этот порт занят Gora')).toBe(true);
    mockCall.mockRejectedValueOnce(Object.assign(new Error('Слишком много портов'), {code: 'RPC_ERROR'}));
    await press(tree, 'Добавить');
    expect(has(tree, 'Слишком много портов')).toBe(true);
    mockCall.mockResolvedValueOnce({ports: []});
    await press(tree, 'Добавить');
    expect(calls('preview.addPort').pop()![1]).toEqual({projectId: 'p1', port: 4000});
  });
  it('takes a port off at once with «Отменить» that adds it back', async () => {
    owner();
    const tree = await pane();
    await open(tree); await press(tree, 'Порт,');
    await press(tree, 'Убрать порт 8080');
    expect(calls('preview.removePort')[0][1]).toEqual({projectId: 'p1', port: 8080});
    const [text, , action] = mockToast.show.mock.calls.find(args => args[0] === 'Порт убран')!;
    expect(text).toBe('Порт убран'); expect(action.label).toBe('Отменить');
    await act(async () => {action.onPress();});
    expect(calls('preview.addPort').pop()![1]).toEqual({projectId: 'p1', port: 8080});
  });
  it('no ports: «Сайт нигде не слушает порт»', async () => {
    owner();
    const tree = await pane({...RUNNING, phase: 'stopped', port: null}, {}, {...PORTS, ports: []});
    await open(tree); await press(tree, 'Порт,');
    expect(has(tree, 'Сайт нигде не слушает порт')).toBe(true);
  });
  it('shows the steps while it starts (four at most) and «Остановить»; a failure shows its line and «Попросить ИИ»', async () => {
    owner();
    let tree = await pane({...RUNNING, phase: 'installing', port: null, steps: [{code: 'detect', state: 'done'}, {code: 'install', params: {manager: 'npm'}, state: 'active'}, {code: 'start', params: {label: 'npm run dev'}, state: 'active'}, {code: 'wait', params: {port: 5173}, state: 'active'}, {code: 'ai-look', state: 'active'}]}, {}, {...PORTS, ports: []});
    await open(tree);
    expect(tree.root.findAll(node => (node.type as unknown) === 'View' && /, (идёт|готово|не получилось)$/.test(node.props.accessibilityLabel ?? ''))).toHaveLength(4);
    expect(pressable(tree, 'Остановить')).toBeTruthy();
    act(() => {mounted.pop()!.unmount();});
    tree = await pane({...RUNNING, phase: 'failed', port: null, failure: {code: 'install-failed'}, steps: [{code: 'detect', state: 'done'}, {code: 'install', params: {manager: 'npm'}, state: 'failed'}]}, {}, {...PORTS, ports: []});
    await open(tree);
    expect(has(tree, 'Не получилось поставить зависимости.')).toBe(true); expect(pressable(tree, 'Запустить снова')).toBeTruthy();
    await press(tree, 'Попросить ИИ');
    expect(calls('preview.runnerAskAi')).toHaveLength(1);
  });
  it('the log: a tail of 20 lines, read again while open, «Копировать»; empty says so', async () => {
    owner();
    const tree = await pane();
    await open(tree);
    expect(has(tree, 'ready in 312 ms')).toBe(false);
    mockCall.mockResolvedValue({lines: Array.from({length: 30}, (_v, n) => `line ${n}`)});
    await press(tree, 'Показать журнал');
    expect(calls('preview.runnerLogs')[0][1]).toEqual({projectId: 'p1', lines: 20});
    expect(has(tree, 'line 29')).toBe(true); expect(has(tree, 'line 5')).toBe(false); expect(pressable(tree, 'Копировать журнал')).toBeTruthy();
    mockCall.mockResolvedValue({lines: []});
    await act(async () => {await new Promise(resolve => setTimeout(resolve, 2100));});
    expect(has(tree, 'Журнал пока пуст')).toBe(true);
  });
  it('a reader: the buttons are one line «Этот телефон только читает»; the port can be chosen but not added', async () => {
    viewer();
    const tree = await pane();
    await open(tree);
    expect(has(tree, 'Этот телефон только читает')).toBe(true); expect(pressable(tree, 'Перезапустить')).toBeUndefined();
    await press(tree, 'Порт,');
    expect(pressable(tree, 'Убрать порт 8080')).toBeUndefined(); expect(disabled(tree, 'Добавить')).toBe(true);
  });
});

describe('B09 версии', () => {
  it('no copy: no row and no bar', async () => {
    owner();
    const tree = await pane();
    expect(pressable(tree, 'Было', 'tab')).toBeUndefined(); expect(pressable(tree, 'Принять')).toBeUndefined();
  });
  it('one copy is chosen by itself: «Было | Стало», its sum, the bar with three words; two windows stay mounted', async () => {
    owner(); withCopy(1);
    const tree = await pane();
    expect(pressable(tree, 'Было', 'tab')).toBeTruthy(); expect(pressable(tree, 'Стало', 'tab')).toBeTruthy(); expect(has(tree, '+42 −7')).toBe(true);
    expect(pressable(tree, 'Принять')).toBeTruthy(); expect(pressable(tree, 'Отклонить')).toBeTruthy(); expect(pressable(tree, 'Доработать…')).toBeTruthy();
    expect(windows.some(item => item.props.port === 5301)).toBe(true); expect(windows.some(item => item.props.port === 5173)).toBe(true);
    expect(tree.root.findAll(node => node.props.testID === 'stage-copy')[0].props.pointerEvents).toBe('auto');
  });
  it('a project that adds work by itself: no «Принять» / «Отклонить» in the bar, only the line about what did not go in', async () => {
    owner(); withCopy(1, {autoApply: true});
    let tree = await pane();
    expect(pressable(tree, 'Принять')).toBeUndefined(); expect(pressable(tree, 'Отклонить')).toBeUndefined();
    expect(has(tree, 'Не добавилось')).toBe(false);
    withCopy(1, {autoApply: true, applyError: {code: 'conflict', conflicts: ['a.css'], at: 1, agentAsked: true}});
    tree = await pane();
    expect(has(tree, 'Не добавилось: пересекается с тем, что уже есть в сайте (a.css). Агент сводит изменения.')).toBe(true);
    expect(pressable(tree, 'Принять')).toBeUndefined();
  });
  it('the decision bar is one slim row: toggle and diff on the left, a glyph «Доработать…», an outline «Отклонить» and an accent «Принять» on the right', async () => {
    owner(); withCopy(1);
    const tree = await pane();
    const row = tree.root.findAll(node => node.props.accessibilityRole === 'tablist' && StyleSheet.flatten(node.props.style)?.height === 30)[0];
    expect(row).toBeTruthy();
    const accept = pressable(tree, 'Принять')!, reject = pressable(tree, 'Отклонить')!, rework = pressable(tree, 'Доработать…')!;
    const sizeOf = (node: renderer.ReactTestInstance) => StyleSheet.flatten(node.props.style instanceof Function ? node.props.style({pressed: false}) : node.props.style);
    expect(sizeOf(accept).minHeight).toBe(34); expect(sizeOf(accept).borderRadius).toBe(17); expect(sizeOf(reject).minHeight).toBe(34);
    expect(rework.props.hitSlop).toBe(4);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Принять', 'Отклонить']));
    expect(has(tree, 'Доработать')).toBe(false); // a glyph, the word is only its accessibility label
  });
  it('the toggle switches the window with «Было» and «Стало»; no separate row', async () => {
    owner(); withCopy(1);
    const tree = await pane();
    expect(pressable(tree, 'Стало', 'tab')!.props.accessibilityState.selected).toBe(true);
    await press(tree, 'Было', 'tab');
    expect(pressable(tree, 'Было', 'tab')!.props.accessibilityState.selected).toBe(true);
    expect(tree.root.findAll(node => node.props.testID === 'stage-main')[0].props.pointerEvents).toBe('auto');
    await press(tree, 'Стало', 'tab');
    expect(tree.root.findAll(node => node.props.testID === 'stage-copy')[0].props.pointerEvents).toBe('auto');
  });
  it('at a large font the diff goes first and «Отклонить» becomes a ✕ that still says its word and rejects', async () => {
    owner(); withCopy(1); mockFontScale = 1.6;
    const tree = await pane();
    expect(has(tree, '+42 −7')).toBe(false);
    expect(texts(tree)).not.toContain('Отклонить'); expect(texts(tree)).toContain('Принять');
    await press(tree, 'Отклонить');
    expect(calls('previewVersion.reject')).toHaveLength(1);
  });
  it('the bar is absent without a pending version, and the toolbar is the only row above the window', async () => {
    owner();
    const tree = await pane();
    expect(pressable(tree, 'Принять')).toBeUndefined(); expect(pressable(tree, 'Было', 'tab')).toBeUndefined();
    expect(pressable(tree, 'Состояние сайта')).toBeTruthy(); expect(pressable(tree, 'Адрес страницы')).toBeTruthy(); expect(pressable(tree, 'Обновить')).toBeTruthy();
    expect(pressable(tree, 'Размер окна')).toBeTruthy(); expect(pressable(tree, 'Ещё')).toBeTruthy();
  });
  it('the header does not fold while a sheet is open, and a sheet that opens brings it back; a touch on the toolbar too', async () => {
    owner();
    const onChrome = jest.fn();
    const tree = await pane(RUNNING, {onChrome});
    act(() => {mainWindow()!.props.onScroll('down');});
    expect(onChrome).toHaveBeenLastCalledWith(false);
    await press(tree, 'Размер окна');
    expect(onChrome).toHaveBeenLastCalledWith(true);
    onChrome.mockClear();
    act(() => {mainWindow()!.props.onScroll('down');});
    expect(onChrome).not.toHaveBeenCalled();
    const bar = tree.root.findAll(node => typeof node.props.onTouchStart === 'function' && node.props.onTouchStart.length === 0)[0];
    act(() => {bar.props.onTouchStart();});
    expect(onChrome).toHaveBeenLastCalledWith(true);
  });
  it('«Было» shows the main site, carries the page over and does not rebuild either window', async () => {
    owner(); withCopy(1);
    const tree = await pane();
    const before = windows.length;
    act(() => {windows.filter(item => item.props.port === 5301).pop()!.props.onState({url: 'http://p5301-abcdefghijklmnopqrstuvwxyz.localhost:41234/pricing', canGoBack: false, loading: false});});
    await press(tree, 'Было', 'tab');
    expect(tree.root.findAll(node => node.props.testID === 'stage-main')[0].props.pointerEvents).toBe('auto');
    expect(mainWindow()!.handle.load).toHaveBeenCalledWith('http://p5173-abcdefghijklmnopqrstuvwxyz.localhost:41234/pricing');
    expect(windows.slice(before).every(item => item.props.port !== 0)).toBe(true);
  });
  it('two copies and none chosen: the chip «Версии задач: 2» opens the list; a pick opens that copy with its sum', async () => {
    owner(); withCopy(2);
    const tree = await pane();
    expect(has(tree, 'Версии задач: 2')).toBe(true); expect(pressable(tree, 'Принять')).toBeUndefined(); expect(pressable(tree, 'Было', 'tab')).toBeUndefined();
    await press(tree, 'Копия:');
    expect(texts(tree)).toEqual(expect.arrayContaining(['Задача card2', 'Задача card4', '+42 −7']));
    await lastPress(tree, 'Задача card4');
    expect(pressable(tree, 'Было', 'tab')).toBeTruthy(); expect(windows.some(item => item.props.port === 5302)).toBe(true); expect(pressable(tree, 'Принять')).toBeTruthy();
  });
  it('Принять: «Принято в сайт» without «Отменить», back to the main site, the line «Закоммитить» leads to Изменения', async () => {
    owner(); withCopy(1);
    mockCall.mockImplementation(async (path: string) => path === 'previewVersion.accept' ? {ok: true, commit: 'abc', files: 3} : null);
    const tree = await pane();
    await press(tree, 'Принять');
    expect(calls('previewVersion.accept')[0][1]).toEqual({chatId: 'ch-r2'});
    expect(mockToast.show).toHaveBeenCalledWith('Принято в сайт', 'success');
    expect(mockToast.show.mock.calls.find(args => args[0] === 'Принято в сайт')![2]).toBeUndefined();
    expect(paneProps.refreshWorkspace).toHaveBeenCalled();
    expect(has(tree, 'Правки в основном сайте не закоммичены')).toBe(true);
    await press(tree, 'Закоммитить');
    expect(paneProps.go).toHaveBeenCalledWith('changes');
  });
  it('the three answers of accept: values the agent made up, a conflict, uncommitted work in the main site', async () => {
    owner(); withCopy(1);
    mockCall.mockImplementation(async (path: string) => path === 'previewVersion.accept' ? {ok: false, code: 'conflict'} : null);
    let tree = await pane();
    await press(tree, 'Принять');
    expect(has(tree, 'Версия конфликтует с основным сайтом')).toBe(true);
    await press(tree, 'Попросить агента решить');
    expect(calls('waiting.rework')[0][1]).toMatchObject({cardId: 'card2'});
    act(() => {mounted.pop()!.unmount();});
    mockCall.mockImplementation(async (path: string) => path === 'previewVersion.accept' ? {ok: false, code: 'main-dirty'} : null);
    tree = await pane();
    await press(tree, 'Принять');
    expect(has(tree, 'В основном сайте есть правки без коммита. Закоммитьте их и повторите')).toBe(true);
    await press(tree, 'Открыть Изменения');
    expect(paneProps.go).toHaveBeenCalledWith('changes');
    act(() => {mounted.pop()!.unmount();});
    mockData['results.list'] = {cards: [card('card4', 'ch-r4', {madeUpPending: 2})], live: [], questions: []};
    mockData['previewVersion.status'] = VERSION;
    tree = await pane();
    expect(has(tree, 'Сначала решите по значениям, которые придумал агент: 2')).toBe(true); expect(disabled(tree, 'Принять')).toBe(true);
    await press(tree, 'Открыть');
    expect(paneProps.openResults).toHaveBeenCalled();
  });
  it('Отклонить is at once with «Отменить» (reopen); a server without reopen asks first with a verb', async () => {
    owner(); withCopy(1);
    const tree = await pane();
    await press(tree, 'Отклонить');
    expect(calls('previewVersion.reject')[0][1]).toEqual({chatId: 'ch-r2'});
    const rejected = mockToast.show.mock.calls.find(args => args[0] === 'Отклонено')!;
    expect(rejected[2].label).toBe('Отменить'); expect(rejected[2].duration).toBe(6000);
    await act(async () => {rejected[2].onPress();});
    expect(calls('previewVersion.reopen').pop()![1]).toEqual({chatId: 'ch-r2'});
    act(() => {mounted.pop()!.unmount();});
    mockToast.show.mockClear(); mockCall.mockClear(); resetCapabilities();
    mockCall.mockImplementation(async (path: string, input: any) => {if (path === 'previewVersion.reopen') throw new ApiError('PROCEDURE_MISSING', path); return null;});
    const old = await pane();
    await press(old, 'Отклонить');
    await act(async () => {await new Promise(resolve => setTimeout(resolve, 300));});
    expect(calls('previewVersion.reject')).toHaveLength(0); expect(has(old, 'Отклонить версию?')).toBe(true);
    await lastPress(old, 'Отклонить версию');
    expect(calls('previewVersion.reject')).toHaveLength(1);
  });
  it('Доработать… opens the field «Что поправить» and sends it to the task\'s card', async () => {
    owner(); withCopy(1);
    const tree = await pane();
    await press(tree, 'Доработать…');
    expect(disabled(tree, 'Отправить')).toBe(true);
    await act(async () => {tree.root.findByProps({accessibilityLabel: 'Что поправить'}).props.onChangeText('Кнопка слишком мелкая');});
    await press(tree, 'Отправить');
    expect(calls('waiting.rework')[0][1]).toEqual({cardId: 'card2', text: 'Кнопка слишком мелкая'});
    expect(mockToast.show).toHaveBeenCalledWith('Отправлено агенту', 'info');
  });
  it('while the agent works the buttons are off and one line says why; with the keyboard up the bar steps aside', async () => {
    owner(); withCopy(1, {working: true});
    let tree = await pane();
    expect(disabled(tree, 'Принять')).toBe(true); expect(disabled(tree, 'Отклонить')).toBe(true);
    expect(has(tree, 'Агент работает, страница обновляется сама')).toBe(true);
    act(() => {mounted.pop()!.unmount();});
    withCopy(1); mockTyping = true;
    tree = await pane();
    expect(pressable(tree, 'Принять')).toBeUndefined();
  });
  it('a reader sees the switch and one line «Решения принимает владелец»', async () => {
    viewer(); withCopy(1);
    const tree = await pane();
    expect(pressable(tree, 'Было', 'tab')).toBeTruthy(); expect(has(tree, 'Решения принимает владелец')).toBe(true); expect(pressable(tree, 'Принять')).toBeUndefined();
  });
  it('a rejected version offers «Вернуть» that reopens it', async () => {
    owner(); withCopy(1, {state: 'rejected'});
    const tree = await pane();
    expect(has(tree, 'Отклонено')).toBe(true);
    await press(tree, 'Вернуть');
    expect(calls('previewVersion.reopen').pop()![1]).toEqual({chatId: 'ch-r2'});
  });
  it('a link that asks for a version opens that task\'s copy', async () => {
    owner(); withCopy(2);
    const tree = await pane(RUNNING, {intent: {versionChatId: 'ch-r4'}});
    expect(windows.some(item => item.props.port === 5302)).toBe(true); expect(has(tree, 'Задача card4')).toBe(true);
  });
  it('a link that asks for a port opens it', async () => {
    owner();
    await pane(RUNNING, {intent: {port: 3000}});
    expect(windows.some(item => item.props.port === 3000)).toBe(true);
  });
});

describe('B10 на весь экран', () => {
  const full = async (extra: Record<string, unknown> = {}, tell: (on: boolean) => void = jest.fn()) => {
    mockData['preview.runnerStatus'] = RUNNING; mockData['preview.ports'] = PORTS; owner();
    const tree = await render(<PreviewFullscreenContext.Provider value={tell}><PreviewPane {...paneProps} {...extra}/></PreviewFullscreenContext.Provider>);
    await press(tree, 'Ещё'); await lastPress(tree, 'На весь экран');
    return tree;
  };
  const labelled = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(n => n.props.accessibilityLabel === label).length;
  it('expands the same window: no push, no second window, the bars go, the project is told, system bars hide', async () => {
    const tell = jest.fn(), tree = await full({}, tell);
    expect(mockPush).not.toHaveBeenCalled(); expect(new Set(windows.map(w => w.handle)).size).toBe(1);
    expect(tell).toHaveBeenLastCalledWith(true);
    expect(mockBridge.setOrientationMode).toHaveBeenCalledWith('sensor'); expect(mockBridge.setImmersive).toHaveBeenCalledWith(true);
    expect(labelled(tree, 'Обновить')).toBe(0); expect(labelled(tree, 'Свернуть')).toBeGreaterThan(0);
  });
  it('«Свернуть» leaves it: everything comes back, system bars and the turn lock are given back', async () => {
    const tell = jest.fn(), tree = await full({}, tell);
    await press(tree, 'Свернуть');
    expect(tell).toHaveBeenLastCalledWith(false);
    expect(mockBridge.setOrientationMode).toHaveBeenLastCalledWith('app'); expect(mockBridge.setImmersive).toHaveBeenLastCalledWith(false);
    expect(labelled(tree, 'Обновить')).toBeGreaterThan(0); expect(labelled(tree, 'Свернуть')).toBe(0); expect(new Set(windows.map(w => w.handle)).size).toBe(1);
  });
  it('Back goes through the pages of the site first, then leaves full screen', async () => {
    const tell = jest.fn(); await full({}, tell);
    act(() => {windows[0].props.onState({url: 'http://p5173-abcdefghijklmnopqrstuvwxyz.localhost:41234/b', canGoBack: true, loading: false});});
    expect(dispatchBack(false)).toBe(true); expect(windows[0].handle.goBack).toHaveBeenCalled(); expect(tell).not.toHaveBeenLastCalledWith(false);
    act(() => {windows[0].props.onState({url: 'http://p5173-abcdefghijklmnopqrstuvwxyz.localhost:41234/', canGoBack: false, loading: false});});
    act(() => {dispatchBack(false);}); expect(tell).toHaveBeenLastCalledWith(false);
    expect(mockBridge.setImmersive).toHaveBeenLastCalledWith(false);
  });
});
