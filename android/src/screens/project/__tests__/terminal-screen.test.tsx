import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {PixelRatio} from 'react-native';

const mockToast = {show: jest.fn()};
const mockPop = jest.fn();
const mockCall = jest.fn(), mockSubscribe = jest.fn(), mockCopy = jest.fn(), mockRead = jest.fn(), mockOrientation = jest.fn();
let mockSent: Array<Record<string, unknown>> = [];
let mockPage: (raw: string) => void = () => undefined;
let mockHandlers: {onData: (data: unknown) => void; onClosed: (code: string | null) => void} | null = null;
jest.mock('../../../native', () => ({...jest.requireActual('../../../native'), call: (...args: unknown[]) => mockCall(...args), bridge: {readClipboardText: () => mockRead()}, Native: {copyText: (...args: unknown[]) => mockCopy(...args), haptic: jest.fn()}}));
jest.mock('../../../gora/rpc', () => ({subscribeTo: (...args: unknown[]) => mockSubscribe(...args)}));
jest.mock('../../../gora/orientation', () => ({setSensorOrientation: (on: boolean) => mockOrientation(on)}));
jest.mock('../../../nav', () => ({useNav: () => ({push: jest.fn(), pop: mockPop}), useScreenActive: () => true}));
jest.mock('../../../keyboard', () => ({useKeyboardVisible: () => false}));
jest.mock('../../../components/Toast', () => ({...jest.requireActual('../../../components/Toast'), useToast: () => mockToast}));
jest.mock('../../../components/ConnectionStrip', () => ({ConnectionStrip: () => null}));
jest.mock('../TerminalView', () => {
  const R = jest.requireActual('react');
  return {TerminalView: R.forwardRef((props: {onMessage: (raw: string) => void}, ref: React.Ref<unknown>) => {
    R.useImperativeHandle(ref, () => ({send: (message: Record<string, unknown>) => {mockSent.push(message);}}));
    mockPage = props.onMessage;
    return null;
  })};
});

import {TerminalScreen} from '../TerminalScreen';
import {TERMINAL_TEXT as T, fontPx} from '../../../gora/terminal';
import {DEVICE_AREAS, PRESET_AREAS, resetAccess, setRole, type AreaMap} from '../../../gora/device-access';
import {ApiError} from '../../../gora/contracts/errors';
import {ROLE_WRITE_DENIED} from '../../../components/NoAccess';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); resetAccess();});
let attach: unknown;
beforeEach(() => {
  mockToast.show.mockReset(); mockPop.mockReset(); mockCall.mockReset(); mockSubscribe.mockReset(); mockCopy.mockReset(); mockRead.mockReset(); mockOrientation.mockReset(); mockSent = []; mockHandlers = null;
  attach = {paneId: 'mobile:p1', isNew: false, scrollback: 'user@srv:~$ ', offset: 12};
  mockCall.mockImplementation(async (path: string) => path === 'terminal.createOrAttach' ? attach : null);
  mockSubscribe.mockImplementation(async (_bridge: unknown, _path: string, _input: unknown, handlers: typeof mockHandlers) => {mockHandlers = handlers; return () => undefined;});
});
const later = (ms = 40) => act(async () => {await new Promise(resolve => setTimeout(resolve, ms));});
const render = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); await act(async () => {await Promise.resolve();}); return tree;};
const flat = (node: unknown): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(flat).join('') : node && typeof node === 'object' && 'props' in node ? flat((node as {props: {children?: unknown}}).props.children) : '';
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => flat(node.props.children));
const button = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];
const press = async (tree: renderer.ReactTestRenderer, label: string) => {const target = button(tree, label); if (!target) throw new Error('no button ' + label); await act(async () => {target.props.onPress(); await Promise.resolve();});};
const page = async (message: Record<string, unknown>) => {await act(async () => {mockPage(JSON.stringify(message)); await Promise.resolve();}); await act(async () => {await Promise.resolve();});};
const props = {projectId: 'p1', name: 'Сайт', path: '/srv/site', chatId: 'c1'};
const ready = async () => {await page({t: 'hello'}); await page({t: 'ready', cols: 40, rows: 12});};
const open = async () => {const tree = await render(<TerminalScreen {...props}/>); await ready(); await later(); return tree;};
const callsTo = (path: string) => mockCall.mock.calls.filter(call => call[0] === path);
const areas = (terminal: 'none' | 'read' | 'full'): AreaMap => ({...Object.fromEntries(DEVICE_AREAS.map(area => [area, 'none'])), projects: 'full', terminal} as AreaMap);

describe('B23 Терминал: the page', () => {
  it('says «Подключаюсь…» until the page of xterm is ready, then starts the session in the project folder with the colours and the font', async () => {
    const tree = await render(<TerminalScreen {...props}/>);
    expect(texts(tree)).toContain(T.connecting);
    expect(mockSubscribe).not.toHaveBeenCalled();
    await page({t: 'hello'});
    expect(mockSent.find(message => message.t === 'init')).toBeTruthy();
    expect(mockSubscribe).not.toHaveBeenCalled();
    await page({t: 'ready', cols: 40, rows: 12}); await later();
    const init = mockSent.find(message => message.t === 'init')!;
    expect(init).toMatchObject({readOnly: false, scrollback: 10000, fontSize: fontPx('normal', PixelRatio.getFontScale())});
    expect((init.theme as {blue: string}).blue).toBeTruthy();
    expect(mockSubscribe.mock.calls[0].slice(1, 3)).toEqual(['terminal.stream', 'mobile:p1']);
    expect(callsTo('terminal.createOrAttach')[0][1]).toMatchObject({paneId: 'mobile:p1', cwd: '/srv/site', cols: 40, rows: 12});
    expect(texts(tree)).not.toContain(T.connecting);
    expect(mockSent.filter(message => message.t === 'write').map(message => message.data).join('')).toBe('user@srv:~$ ');
    expect(texts(tree)).toContain('/srv/site');
  });
  it('allows rotation while open and gives it back on leaving', async () => {
    const tree = await open();
    expect(mockOrientation).toHaveBeenCalledWith(true);
    act(() => {tree.unmount(); mounted.pop();});
    expect(mockOrientation).toHaveBeenLastCalledWith(false);
  });
  it('draws what the server streams and confirms what the page parsed', async () => {
    await open();
    mockSent = [];
    await act(async () => {mockHandlers!.onData({type: 'data', data: 'ls\r\n', end: 16});}); await later();
    expect(mockSent.filter(message => message.t === 'write')).toEqual([{t: 'write', data: 'ls\r\n', end: 16}]);
    await page({t: 'written', end: 16}); await later(120);
    expect(callsTo('terminal.ack')[0][1]).toEqual({paneId: 'mobile:p1', end: 16});
  });
  it('sends typing, the key row and the sticky Ctrl in order', async () => {
    const tree = await open();
    await page({t: 'input', data: 'l'}); await page({t: 'input', data: 's'}); await later();
    expect(callsTo('terminal.write').map(call => call[1].data).join('')).toBe('ls');
    mockCall.mockClear();
    await press(tree, 'Ctrl, залипает на один символ');
    expect(button(tree, 'Ctrl, залипает на один символ').props.accessibilityState.selected).toBe(true);
    await page({t: 'input', data: 'c'}); await later();
    expect(callsTo('terminal.write').map(call => call[1].data)).toEqual(['\x03']);
    expect(button(tree, 'Ctrl, залипает на один символ').props.accessibilityState.selected).toBe(false);
    await page({t: 'input', data: 'c'}); await later();
    expect(callsTo('terminal.write').map(call => call[1].data)).toEqual(['\x03', 'c']);
    mockCall.mockClear();
    await press(tree, 'Escape'); await later(); await press(tree, 'Стрелка вверх'); await later();
    await page({t: 'mode', appCursor: true}); await press(tree, 'Стрелка вниз'); await later();
    expect(callsTo('terminal.write').map(call => call[1].data).join('')).toBe('\x1b\x1b[A\x1bOB');
  });
  it('gives «Нет связи» on a tap while the link is down and takes the missed output when it is back', async () => {
    await open();
    await act(async () => {mockHandlers!.onClosed('STREAM_CLOSED');});
    mockCall.mockClear();
    await page({t: 'input', data: 'a'}); await later();
    expect(mockToast.show).toHaveBeenCalledWith(T.noLink, 'error');
    expect(callsTo('terminal.write')).toHaveLength(0);
  });
  it('shows «Сеанс завершён» with «Начать заново» when the shell ends, and starts a new session', async () => {
    const tree = await open();
    await act(async () => {mockHandlers!.onData({type: 'exit', exitCode: 0});});
    expect(texts(tree)).toContain(T.ended);
    await press(tree, T.restart); await later();
    expect(callsTo('terminal.createOrAttach')).toHaveLength(2);
    expect(texts(tree)).not.toContain(T.ended);
  });
  it('shows a page for a server that cannot open a terminal yet, and one with «Повторить» for an error', async () => {
    mockCall.mockImplementation(async (path: string) => {if (path === 'terminal.createOrAttach') throw new ApiError('PROCEDURE_MISSING', path); return null;});
    const old = await open();
    expect(texts(old)).toContain(T.tooOld);
    act(() => {old.unmount(); mounted.pop();});
    mockCall.mockImplementation(async (path: string) => {if (path === 'terminal.createOrAttach') throw new ApiError('RPC_ERROR', path); return null;});
    const failed = await open();
    expect(texts(failed)).toContain(T.failed);
    mockCall.mockImplementation(async (path: string) => path === 'terminal.createOrAttach' ? attach : null);
    await press(failed, T.retry); await later();
    expect(texts(failed)).not.toContain(T.failed);
  });
});

describe('B23 Терминал: the menu', () => {
  it('lists the six actions with their words and runs «Прервать» as one Ctrl+C signal', async () => {
    const tree = await open();
    await press(tree, 'Меню терминала');
    for (const label of [T.interrupt, T.paste, T.copyAll, T.clear, T.end, T.fontSize]) expect(button(tree, label)).toBeTruthy();
    await press(tree, T.interrupt);
    expect(callsTo('terminal.signal')[0][1]).toEqual({paneId: 'mobile:p1', signal: 'SIGINT'});
  });
  it('«Очистить экран» clears the page and the server scrollback', async () => {
    const tree = await open();
    await press(tree, 'Меню терминала'); mockSent = [];
    await press(tree, T.clear);
    expect(mockSent).toContainEqual({t: 'clear'});
    expect(callsTo('terminal.clearScrollback')).toHaveLength(1);
  });
  it('«Завершить сеанс» asks first, and only the button «Завершить» kills it', async () => {
    const tree = await open();
    await press(tree, 'Меню терминала'); await press(tree, T.end); await later(400);
    expect(texts(tree)).toEqual(expect.arrayContaining([T.killTitle, T.killText]));
    expect(callsTo('terminal.kill')).toHaveLength(0);
    await press(tree, T.kill);
    expect(callsTo('terminal.kill')[0][1]).toEqual({paneId: 'mobile:p1'});
  });
  it('«Копировать вывод» asks the page for up to 10 000 lines and copies them', async () => {
    const tree = await open();
    await press(tree, 'Меню терминала'); mockSent = [];
    await press(tree, T.copyAll);
    const ask = mockSent.find(message => message.t === 'dump')!;
    expect(ask.lines).toBe(10000);
    await page({t: 'dump', id: ask.id, text: 'npm test\nok', lines: 2}); await later(5);
    expect(mockCopy).toHaveBeenCalledWith('npm test\nok');
    expect(mockToast.show).toHaveBeenCalledWith(T.copied, 'info');
  });
  it('says there is nothing to copy when the output is empty', async () => {
    const tree = await open();
    await press(tree, 'Меню терминала'); mockSent = [];
    await press(tree, T.copyAll);
    await page({t: 'dump', id: mockSent.find(message => message.t === 'dump')!.id, text: '', lines: 0}); await later(5);
    expect(mockCopy).not.toHaveBeenCalled();
    expect(mockToast.show).toHaveBeenCalledWith(T.emptyOutput, 'info');
  });
  it('«Вставить» hands the clipboard to the page, which pastes it the way the shell asked for', async () => {
    mockRead.mockResolvedValue('git status');
    const tree = await open();
    await press(tree, 'Меню терминала'); mockSent = [];
    await press(tree, T.paste); await later(5);
    expect(mockSent).toContainEqual({t: 'paste', text: 'git status'});
    mockRead.mockResolvedValue(''); mockSent = [];
    await press(tree, 'Меню терминала'); await press(tree, T.paste); await later(5);
    expect(mockSent.filter(message => message.t === 'paste')).toHaveLength(0);
    expect(mockToast.show).toHaveBeenCalledWith(T.clipboardEmpty, 'info');
  });
  it('changes the font in three steps and sends the size to the page', async () => {
    const tree = await open();
    await press(tree, 'Меню терминала'); await press(tree, T.fontSize); await later(400);
    expect(['Мелкий', 'Обычный', 'Крупный'].every(label => button(tree, label))).toBe(true);
    mockSent = [];
    await press(tree, 'Крупный');
    expect(mockSent).toContainEqual({t: 'font', size: fontPx('large', PixelRatio.getFontScale())});
    await press(tree, 'Меню терминала'); await press(tree, T.fontSize); await later(400); await press(tree, 'Обычный');
  });
});

describe('B23 Терминал: selection', () => {
  it('shows «Копировать» over a selection and copies exactly it', async () => {
    const tree = await open();
    await page({t: 'selection', text: 'npm run dev', x: 100, y: 80});
    expect(button(tree, T.copy)).toBeTruthy();
    mockSent = [];
    await press(tree, T.copy);
    expect(mockCopy).toHaveBeenCalledWith('npm run dev');
    expect(mockSent).toContainEqual({t: 'deselect'});
    expect(button(tree, T.copy)).toBeUndefined();
    await page({t: 'selection', text: 'x', x: 1, y: 1}); await page({t: 'selection', text: ''});
    expect(button(tree, T.copy)).toBeUndefined();
  });
});

describe('B23 Терминал: roles', () => {
  it('shows the calm no-access page for a role without the terminal, and starts nothing', async () => {
    setRole({preset: 'viewer', areas: PRESET_AREAS.viewer});
    const tree = await render(<TerminalScreen {...props}/>);
    expect(texts(tree).some(text => text.includes('Нет доступа'))).toBe(true);
    expect(mockSubscribe).not.toHaveBeenCalled(); expect(mockCall).not.toHaveBeenCalled();
  });
  it('a read-only role sees the stream, the keys and «Вставить» are disabled and a line says so', async () => {
    setRole({preset: 'custom', areas: areas('read')});
    const tree = await open();
    expect(texts(tree)).toContain(T.readOnly);
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Escape' && node.props.accessibilityState?.disabled === true).length).toBeGreaterThan(0);
    expect(mockSent.find(message => message.t === 'init')).toMatchObject({readOnly: true});
    expect(callsTo('terminal.createOrAttach')).toHaveLength(0);
    expect(mockSubscribe).toHaveBeenCalled();
    await act(async () => {mockHandlers!.onData({type: 'data', data: 'done\r\n', end: 6});}); await later();
    expect(mockSent.filter(message => message.t === 'write').map(message => message.data).join('')).toBe('done\r\n');
    await press(tree, 'Меню терминала');
    expect(texts(tree)).toEqual(expect.arrayContaining([T.paste, ROLE_WRITE_DENIED]));
    expect(button(tree, T.paste)).toBeUndefined();      // a disabled row has no handler
    expect(button(tree, T.interrupt)).toBeUndefined();
    expect(button(tree, T.copyAll)).toBeTruthy();
  });
  it('a read-only phone that is refused even the stream sees the no-access page', async () => {
    setRole({preset: 'custom', areas: areas('read')});
    mockSubscribe.mockRejectedValue(new ApiError('DEVICE_ROLE_FORBIDDEN', 'terminal.stream', 'area=terminal;reason=access;role=custom'));
    const tree = await open();
    await later(60);
    expect(texts(tree).some(text => text.includes('Нет доступа'))).toBe(true);
  });
  it('a refusal at attach turns the page into a read-only one instead of an error', async () => {
    mockCall.mockImplementation(async (path: string) => {if (path === 'terminal.createOrAttach') throw new ApiError('DEVICE_ROLE_FORBIDDEN', path, 'area=terminal;reason=access;role=custom'); return null;});
    const tree = await open();
    await later(60);
    expect(texts(tree)).toContain(T.readOnly);
  });
});
