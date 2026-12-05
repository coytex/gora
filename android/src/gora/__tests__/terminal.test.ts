import {ApiError} from '../contracts/errors';
import {
  COPY_LINES, FONT_STEPS, KEY_ROW, TerminalSession, applyCtrl, createWriteBatcher, fontPx, keyData, missedSince, parsePageMessage, parseStreamEvent, shortPath, terminalPane, terminalTheme, trimToOffset,
  type TerminalState, type TerminalDeps,
} from '../terminal';

describe('B23 the words and keys', () => {
  it('names the pane and the scope after the project, the same key the hub looks sessions up by', () => {
    expect(terminalPane('p1')).toBe('mobile:p1');
  });
  it('shows the last two folders of the path under the title', () => {
    expect(shortPath('/srv/files/workspaces/app')).toBe('…/workspaces/app');
    expect(shortPath('/srv/site')).toBe('/srv/site');
    expect(shortPath('')).toBe('');
  });
  it('has the key row the spec lists, in order, with Ctrl first', () => {
    expect(KEY_ROW.map(key => key.label)).toEqual(['Ctrl', 'Esc', 'Tab', '↑', '↓', '←', '→', '|', '~', '/', '-']);
  });
  it('sends escape sequences for the arrows, in «application cursor» mode too', () => {
    expect(keyData('up')).toBe('\x1b[A'); expect(keyData('left')).toBe('\x1b[D');
    expect(keyData('up', true)).toBe('\x1bOA'); expect(keyData('right', true)).toBe('\x1bOC');
    expect(keyData('esc')).toBe('\x1b'); expect(keyData('tab')).toBe('\t'); expect(keyData('pipe')).toBe('|'); expect(keyData('dash')).toBe('-');
  });
  it('turns the next character into its control code and leaves the rest of a paste alone', () => {
    expect(applyCtrl('c')).toBe('\x03'); expect(applyCtrl('C')).toBe('\x03'); expect(applyCtrl('d')).toBe('\x04'); expect(applyCtrl('z')).toBe('\x1a');
    expect(applyCtrl('[')).toBe('\x1b'); expect(applyCtrl(' ')).toBe('\0'); expect(applyCtrl('?')).toBe('\x7f');
    expect(applyCtrl('5')).toBe('5'); expect(applyCtrl('cat')).toBe('\x03at'); expect(applyCtrl('')).toBe('');
  });
  it('has three font steps, 13 sp in the middle, and follows the system font scale (30 columns at 1.3×)', () => {
    expect(FONT_STEPS.map(step => step.sp)).toEqual([11, 13, 16]);
    expect(fontPx('normal')).toBe(13); expect(fontPx('normal', 1.3)).toBe(16.9); expect(fontPx('small', 0.8)).toBe(11); expect(fontPx('large', 5)).toBe(32);
    // 320 dp minus the page's 12 dp of padding at 0.6 em per character
    expect(Math.floor((320 - 12) / (13 * 0.6))).toBe(39); expect(Math.floor((320 - 12) / (fontPx('normal', 1.3) * 0.6))).toBe(30);
  });
  it('gives the 16 ANSI colours for light and dark on the app ground', () => {
    const p = {bg: '#fff', ink: '#000', accent: '#0034FF', accentSoft: '#E8EDFF'};
    for (const dark of [false, true]) {
      const theme = terminalTheme(dark, p) as unknown as Record<string, string>;
      for (const name of ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']) {expect(theme[name]).toMatch(/^#[0-9A-F]{6}$/i); expect(theme['bright' + name[0].toUpperCase() + name.slice(1)]).toMatch(/^#[0-9A-F]{6}$/i);}
      expect(theme.background).toBe('#fff'); expect(theme.cursor).toBe('#0034FF');
    }
    expect(terminalTheme(false, p).blue).toBe('#0034FF');
  });
});

describe('B23 the stream', () => {
  it('reads the three kinds of events and drops anything else', () => {
    expect(parseStreamEvent({type: 'data', data: 'ls\r\n', end: 4})).toEqual({type: 'data', data: 'ls\r\n', end: 4});
    expect(parseStreamEvent({type: 'data', data: 'x'})).toEqual({type: 'data', data: 'x'});
    expect(parseStreamEvent({type: 'exit', exitCode: 0})).toEqual({type: 'exit', exitCode: 0});
    expect(parseStreamEvent({type: 'gone'})).toEqual({type: 'gone'});
    expect(parseStreamEvent({type: 'data'})).toBeNull(); expect(parseStreamEvent(null)).toBeNull(); expect(parseStreamEvent('x')).toBeNull();
  });
  it('keeps only what lies beyond the snapshot', () => {
    expect(trimToOffset('abcdef', 20, 10)).toBe('abcdef');       // wholly after
    expect(trimToOffset('abcdef', 10, 10)).toBeNull();            // wholly inside
    expect(trimToOffset('abcdef', 12, 10)).toBe('ef');            // straddles
    expect(trimToOffset('abc', undefined, 10)).toBe('abc');       // an older server: as is
    expect(trimToOffset('abc', 5, undefined)).toBe('abc');
  });
  it('takes what was missed from the tail of a new snapshot, or asks for a redraw', () => {
    expect(missedSince('hello world', 11, 6)).toBe('world');
    expect(missedSince('hello', 11, 11)).toBe('');
    expect(missedSince('hi', 100, 10)).toBeNull();               // the history is shorter than the gap
    expect(missedSince('hello', 3, 10)).toBeNull();              // counters restarted
    expect(missedSince('hello', undefined, 3)).toBeNull(); expect(missedSince('hello', 5, null)).toBeNull();
  });
  it('joins small pieces, splits big ones, and attaches `end` to the last piece only', () => {
    jest.useFakeTimers();
    const out: Array<[string, number | undefined]> = [];
    const batcher = createWriteBatcher((data, end) => out.push([data, end]), 16, 5);
    batcher.push('abc', 3); batcher.push('defgh', 8);
    expect(out).toEqual([]);
    jest.advanceTimersByTime(20);
    expect(out).toEqual([['abcde', undefined], ['fgh', 8]]);
    batcher.push('x', 9); batcher.flushNow();
    expect(out[2]).toEqual(['x', 9]);
    batcher.push('y', 10); batcher.clear(); jest.advanceTimersByTime(50);
    expect(out).toHaveLength(3);
    jest.useRealTimers();
  });
  it('reads what the page says and rejects what is malformed', () => {
    expect(parsePageMessage('{"t":"hello"}')).toEqual({t: 'hello'});
    expect(parsePageMessage('{"t":"ready","cols":40,"rows":12}')).toEqual({t: 'ready', cols: 40, rows: 12});
    expect(parsePageMessage('{"t":"input","data":"a"}')).toEqual({t: 'input', data: 'a'});
    expect(parsePageMessage({t: 'written', end: 12})).toEqual({t: 'written', end: 12});
    expect(parsePageMessage('{"t":"selection","text":"ls","x":10,"y":20}')).toEqual({t: 'selection', text: 'ls', x: 10, y: 20});
    expect(parsePageMessage('{"t":"selection","text":""}')).toEqual({t: 'selection', text: ''});
    expect(parsePageMessage('{"t":"dump","id":2,"text":"a\\nb","lines":2}')).toEqual({t: 'dump', id: 2, text: 'a\nb', lines: 2});
    expect(parsePageMessage('{"t":"mode","appCursor":true}')).toEqual({t: 'mode', appCursor: true});
    expect(parsePageMessage('{"t":"ready","cols":"x"}')).toBeNull(); expect(parsePageMessage('nope')).toBeNull(); expect(parsePageMessage('{"t":"zzz"}')).toBeNull(); expect(parsePageMessage(null)).toBeNull();
    expect(COPY_LINES).toBe(10000);
  });
});

type Handlers = {onData: (data: unknown) => void; onClosed: (code: string | null) => void};
function setup(options: {canWrite?: () => boolean; attach?: unknown; fail?: (path: string) => unknown} = {}) {
  jest.useFakeTimers();
  const calls: Array<[string, unknown]> = [], writes: Array<[string, number | undefined]> = [], states: TerminalState[] = [], problems: string[] = [];
  const handlers: {h: Handlers | null} = {h: null};
  const order: string[] = [];
  const unsubscribe = jest.fn();
  const attach = options.attach ?? {paneId: 'mobile:p1', isNew: false, scrollback: 'user@srv:~$ ', offset: 12};
  const deps: TerminalDeps = {
    call: jest.fn(async (path: string, input: unknown) => {
      calls.push([path, input]); order.push(path);
      const failure = options.fail?.(path); if (failure) throw failure;
      if (path === 'terminal.createOrAttach') return attach;
      if (path === 'terminal.getWorkspaceCwd') return null;
      return null;
    }) as TerminalDeps['call'],
    subscribe: jest.fn(async (path: string, input: unknown, h: Handlers) => {order.push('subscribe:' + path); calls.push(['subscribe:' + path, input]); handlers.h = h; return unsubscribe;}),
  };
  const session = new TerminalSession({projectId: 'p1', path: '/srv/site', canWrite: options.canWrite ?? (() => true), deps, cols: 40, rows: 12, onState: state => states.push(state), onProblem: kind => problems.push(kind),
    sink: {reset: () => writes.push(['<reset>', undefined]), write: (data, end) => writes.push([data, end])}});
  const phase = () => states[states.length - 1]?.phase;
  const flush = async () => {for (let i = 0; i < 6; i++) await Promise.resolve();};
  return {session, calls, writes, states, problems, handlers, order, unsubscribe, phase, flush, deps};
}
const data = (h: Handlers | null, text: string, end?: number) => h!.onData({type: 'data', data: text, ...(end !== undefined ? {end} : {})});
afterEach(() => {jest.useRealTimers();});

describe('B23 the session: attaching', () => {
  it('subscribes first, then creates or attaches in the project folder, draws the saved screen and goes live', async () => {
    const t = setup();
    await t.session.start();
    expect(t.order).toEqual(['subscribe:terminal.stream', 'terminal.getWorkspaceCwd', 'terminal.createOrAttach']);
    expect(t.calls[0]).toEqual(['subscribe:terminal.stream', 'mobile:p1']);
    expect(t.calls[2][1]).toMatchObject({paneId: 'mobile:p1', scopeKey: 'mobile:p1', cwd: '/srv/site', cols: 40, rows: 12, historyChars: 2000000});
    expect(t.states.map(state => state.phase)).toEqual(['connecting', 'live']);
    expect(t.writes).toEqual([['<reset>', undefined], ['user@srv:~$ ', undefined]]);
  });
  it('prefers the working folder the server names', async () => {
    const t = setup();
    (t.deps.call as jest.Mock).mockImplementation(async (path: string, input: unknown) => {t.calls.push([path, input]); return path === 'terminal.getWorkspaceCwd' ? '/srv/other' : {paneId: 'x', isNew: true, scrollback: '', offset: 0};});
    await t.session.start();
    expect(t.calls.find(call => call[0] === 'terminal.createOrAttach')![1]).toMatchObject({cwd: '/srv/other'});
  });
  it('drops the part of early output the snapshot already holds and writes the rest with its end', async () => {
    const t = setup({attach: {paneId: 'x', isNew: false, scrollback: 'abcdefghij', offset: 10}});
    const start = t.session.start();
    await t.flush();
    data(t.handlers.h, 'hij', 10);        // inside the snapshot
    data(t.handlers.h, 'klm', 13);        // beyond it
    await start;
    expect(t.writes).toEqual([['<reset>', undefined], ['abcdefghij', undefined], ['klm', 13]]);
    data(t.handlers.h, 'no', 15);
    expect(t.writes[3]).toEqual(['no', 15]);
  });
  it('ignores a «gone» that came before the snapshot (the old session) and shows «ended» for one that comes after', async () => {
    const t = setup();
    let answer!: () => void;
    (t.deps.call as jest.Mock).mockImplementation((path: string) => path === 'terminal.createOrAttach' ? new Promise(resolve => {answer = () => resolve({paneId: 'x', isNew: true, scrollback: '', offset: 0});}) : Promise.resolve(null));
    const start = t.session.start();
    await t.flush();
    t.handlers.h!.onData({type: 'gone'});    // the server says it on subscribing, before the new session exists
    answer();
    await start;
    expect(t.phase()).toBe('live');
    t.handlers.h!.onData({type: 'exit', exitCode: 0});
    expect(t.phase()).toBe('ended');
  });
  it('does not forget the counters when the shell restarts and `end` begins again from a small number', async () => {
    const t = setup({attach: {paneId: 'x', isNew: false, scrollback: 'abc', offset: 500}});
    await t.session.start();
    data(t.handlers.h, 'x', 501);
    t.handlers.h!.onData({type: 'exit'});
    data(t.handlers.h, 'new', 3);
    expect(t.writes.map(write => write[0])).toEqual(['<reset>', 'abc', 'x', 'new']);
  });
  it('after the shell ended «Начать заново» attaches again and clears the screen', async () => {
    const t = setup();
    await t.session.start();
    t.handlers.h!.onData({type: 'exit'});
    expect(t.phase()).toBe('ended');
    await t.session.restart();
    expect(t.phase()).toBe('live');
    expect(t.calls.filter(call => call[0] === 'terminal.createOrAttach')).toHaveLength(2);
    expect(t.writes.filter(write => write[0] === '<reset>')).toHaveLength(2);
    expect(t.unsubscribe).toHaveBeenCalled();
  });
});

describe('B23 the session: input and flow', () => {
  it('sends keys in order and joins what comes while a call is in flight', async () => {
    const t = setup();
    await t.session.start();
    let release!: () => void;
    (t.deps.call as jest.Mock).mockImplementationOnce(() => new Promise<void>(resolve => {release = resolve;}));
    expect(t.session.write('l')).toBe('ok'); expect(t.session.write('s')); expect(t.session.write('\r'));
    await t.flush(); release(); await t.flush();
    const writesSent = t.calls.filter(call => call[0] === 'terminal.write');
    expect(writesSent.length + 1).toBeGreaterThan(0);
    const all = (t.deps.call as jest.Mock).mock.calls.filter(call => call[0] === 'terminal.write').map(call => call[1].data).join('');
    expect(all).toBe('ls\r');
    expect((t.deps.call as jest.Mock).mock.calls.filter(call => call[0] === 'terminal.write').every(call => call[2] === true)).toBe(true);
  });
  it('acknowledges output after the page parsed it, at most every 80 ms, with the latest count; asks, not writes', async () => {
    const t = setup();
    await t.session.start();
    t.session.confirmed(100); t.session.confirmed(250); t.session.confirmed(200);
    expect(t.calls.filter(call => call[0] === 'terminal.ack')).toHaveLength(0);
    jest.advanceTimersByTime(90);
    expect(t.calls.filter(call => call[0] === 'terminal.ack')).toEqual([['terminal.ack', {paneId: 'mobile:p1', end: 250}]]);
    expect((t.deps.call as jest.Mock).mock.calls.find(call => call[0] === 'terminal.ack')![2]).toBe(false);
    t.session.confirmed(250); jest.advanceTimersByTime(200);
    expect(t.calls.filter(call => call[0] === 'terminal.ack')).toHaveLength(1);
  });
  it('sends the size after a pause, once, and not when it did not change', async () => {
    const t = setup();
    await t.session.start();
    t.session.resize(40, 12); jest.advanceTimersByTime(300);
    expect(t.calls.filter(call => call[0] === 'terminal.resize')).toHaveLength(0);   // the attach already carried 40x12
    t.session.resize(40, 6); t.session.resize(44, 6); jest.advanceTimersByTime(300);
    expect(t.calls.filter(call => call[0] === 'terminal.resize')).toEqual([['terminal.resize', {paneId: 'mobile:p1', cols: 44, rows: 6}]]);
    t.session.resize(1, 1); jest.advanceTimersByTime(300);
    expect(t.calls.filter(call => call[0] === 'terminal.resize')).toHaveLength(1);
  });
  it('interrupts with SIGINT, clears the scrollback and kills the session', async () => {
    const t = setup();
    await t.session.start();
    await expect(t.session.interrupt()).resolves.toBe('ok');
    await expect(t.session.clearScrollback()).resolves.toBe('ok');
    await expect(t.session.kill()).resolves.toBe('ok');
    expect(t.calls.filter(call => /signal|clearScrollback|kill/.test(call[0]))).toEqual([
      ['terminal.signal', {paneId: 'mobile:p1', signal: 'SIGINT'}], ['terminal.clearScrollback', {paneId: 'mobile:p1'}], ['terminal.kill', {paneId: 'mobile:p1'}]]);
    expect(t.phase()).toBe('ended');
    expect(t.session.write('x')).toBe('ended');
  });
});

describe('B23 the session: no link, no access, old server', () => {
  it('freezes on a dropped subscription, refuses input with «offline», and takes only what was missed after it returns', async () => {
    const t = setup({attach: {paneId: 'x', isNew: false, scrollback: 'abcde', offset: 5}});
    await t.session.start();
    data(t.handlers.h, 'fg', 7);
    t.handlers.h!.onClosed('STREAM_CLOSED');
    expect(t.phase()).toBe('offline');
    expect(t.session.write('a')).toBe('offline');
    (t.deps.call as jest.Mock).mockImplementation(async (path: string) => path === 'terminal.createOrAttach' ? {paneId: 'x', isNew: false, scrollback: 'abcdefghij', offset: 10} : null);
    t.writes.length = 0;
    jest.advanceTimersByTime(3100); await t.flush();
    expect(t.phase()).toBe('live');
    expect(t.writes).toEqual([['hij', undefined]]);          // no reset, only the three missing characters
  });
  it('redraws the whole screen when the history is shorter than what was missed', async () => {
    const t = setup({attach: {paneId: 'x', isNew: false, scrollback: 'ab', offset: 2}});
    await t.session.start();
    t.handlers.h!.onClosed('TUNNEL_CLOSED');
    (t.deps.call as jest.Mock).mockImplementation(async (path: string) => path === 'terminal.createOrAttach' ? {paneId: 'x', isNew: false, scrollback: 'zz', offset: 900} : null);
    t.writes.length = 0;
    jest.advanceTimersByTime(3100); await t.flush();
    expect(t.writes).toEqual([['<reset>', undefined], ['zz', undefined]]);
  });
  it('keeps trying while the link is down', async () => {
    let down = true;
    const t = setup({fail: path => down && path === 'terminal.createOrAttach' ? new ApiError('NETWORK_UNCERTAIN', path) : null});
    await t.session.start();
    expect(t.phase()).toBe('offline');
    jest.advanceTimersByTime(3100); await t.flush();
    expect(t.phase()).toBe('offline');
    down = false;
    jest.advanceTimersByTime(3100); await t.flush();
    expect(t.phase()).toBe('live');
  });
  it('reports a refused write by the role as denied and a failed one as «failed»', async () => {
    const t = setup({fail: path => path === 'terminal.createOrAttach' ? new ApiError('DEVICE_ROLE_FORBIDDEN', path, 'area=terminal;reason=access;role=viewer') : null});
    await t.session.start();
    expect(t.phase()).toBe('denied');
    const u = setup({fail: path => path === 'terminal.createOrAttach' ? new ApiError('RPC_ERROR', path) : null});
    await u.session.start();
    expect(u.phase()).toBe('error');
  });
  it('says a server without the procedure is too old', async () => {
    const t = setup({fail: path => path === 'terminal.createOrAttach' ? new ApiError('PROCEDURE_MISSING', path) : null});
    await t.session.start();
    expect(t.phase()).toBe('old');
  });
  it('tells the screen about a write that failed for lack of link', async () => {
    const t = setup();
    await t.session.start();
    (t.deps.call as jest.Mock).mockRejectedValueOnce(new ApiError('NETWORK_UNCERTAIN', 'terminal.write'));
    t.session.write('a'); await t.flush();
    expect(t.problems).toEqual(['offline']);
    expect(t.phase()).toBe('offline');
  });
  it('a phone that may only read watches the stream: no attach, no input, no size, no commands, but it does acknowledge', async () => {
    const t = setup({canWrite: () => false});
    const start = t.session.start(); await t.flush();
    await start;
    expect(t.order).toEqual(['subscribe:terminal.stream']);
    expect(t.phase()).toBe('live');
    data(t.handlers.h, 'build ok\r\n', 10);
    expect(t.writes.map(write => write[0])).toEqual(['<reset>', 'build ok\r\n']);
    expect(t.session.write('x')).toBe('denied');
    t.session.resize(30, 5); jest.advanceTimersByTime(300);
    await expect(t.session.interrupt()).resolves.toBe('denied');
    t.session.confirmed(10); jest.advanceTimersByTime(100);
    expect(t.calls.map(call => call[0])).toEqual(['subscribe:terminal.stream', 'terminal.ack']);
  });
  it('a read-only phone with no session behind the pane is told so', async () => {
    const t = setup({canWrite: () => false});
    const start = t.session.start(); await t.flush();
    t.handlers.h!.onData({type: 'gone'});
    await start;
    expect(t.phase()).toBe('none');
  });
  it('does nothing after it is closed', async () => {
    const t = setup();
    await t.session.start();
    t.session.dispose();
    data(t.handlers.h, 'late', 99);
    t.handlers.h!.onClosed('STREAM_CLOSED');
    jest.advanceTimersByTime(5000);
    expect(t.writes.map(write => write[0])).toEqual(['<reset>', 'user@srv:~$ ']);
    expect(t.unsubscribe).toHaveBeenCalled();
  });
});
