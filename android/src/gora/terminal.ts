import {errorCode} from '../native';
import {OFFLINE_CODES} from './contracts/errors';
import {ROLE_FORBIDDEN, roleForbidden} from './device-access';
import {procedureMissing} from './capabilities';
import type {TerminalAttach} from './contracts';

/**
 * Area B, B23 «Терминал»: one shell per project in the project folder, shown by xterm.js in a WebView (assets/terminal) and fed by the
 * server's `terminal.stream`. This file holds what is not a view: the words, the keys, the pane name, the font steps, the stream bookkeeping
 * (characters counted by `end`, the snapshot `offset`, the acknowledgements) and `TerminalSession`, the one object that attaches, reattaches
 * after a dropped link, writes in order and tells the screen in what phase it is. It knows nothing about React or the WebView.
 */

export const TERMINAL_TEXT = {
  title: 'Терминал', connecting: 'Подключаюсь…', ended: 'Сеанс завершён', restart: 'Начать заново', noLink: 'Нет связи', readOnly: 'Этот телефон только читает',
  newOnly: 'Показывается только новый вывод', none: 'Сеанса нет', noneDetail: 'Он появится, когда его запустят с другого устройства.', failed: 'Не удалось открыть терминал', retry: 'Повторить',
  killTitle: 'Завершить сеанс?', killText: 'Процессы, запущенные в терминале, остановятся.', kill: 'Завершить', copied: 'Вывод скопирован', copiedSelection: 'Скопировано', emptyOutput: 'Вывода пока нет',
  copy: 'Копировать', paste: 'Вставить', pasted: 'Вставлено', clipboardEmpty: 'Буфер обмена пуст', interrupt: 'Прервать', clear: 'Очистить экран', copyAll: 'Копировать вывод', fontSize: 'Размер шрифта', end: 'Завершить сеанс',
  tooOld: 'Терминал заработает после обновления сервера', tooOldDetail: 'Сервер пока не умеет открывать терминал. Обновите Gora на сервере.',
} as const;

/** The pane and the scope of a project's phone terminal: the hub looks for sessions by the same scope key (`terminal.listSessionsByScopeKey`). */
export const terminalPane = (projectId: string) => `mobile:${projectId}`;
/** The phone keeps the last 10 000 lines; the server keeps 2 MB of history (`historyChars`). */
export const COPY_LINES = 10000;
export const HISTORY_CHARS = 2_000_000;

/** «…/site/app» for the header: the last two folders of the project path. */
export function shortPath(path: string): string {
  const parts = path.split('/').filter(Boolean);
  if (!parts.length) return path || '';
  return parts.length <= 2 ? `/${parts.join('/')}` : `…/${parts.slice(-2).join('/')}`;
}

// ----------------------------------------------------------------------------- keys

export type KeyId = 'ctrl' | 'esc' | 'tab' | 'up' | 'down' | 'left' | 'right' | 'pipe' | 'tilde' | 'slash' | 'dash';
export type KeyDef = {id: KeyId; label: string; /** the spoken name */ name: string; icon?: 'arrow-up' | 'arrow-down' | 'arrow-left' | 'arrow-right'};
/** The row over the keyboard, left to right (a row that scrolls): what a phone keyboard does not have. */
export const KEY_ROW: readonly KeyDef[] = [
  {id: 'ctrl', label: 'Ctrl', name: 'Ctrl, залипает на один символ'}, {id: 'esc', label: 'Esc', name: 'Escape'}, {id: 'tab', label: 'Tab', name: 'Tab'},
  {id: 'up', label: '↑', name: 'Стрелка вверх', icon: 'arrow-up'}, {id: 'down', label: '↓', name: 'Стрелка вниз', icon: 'arrow-down'},
  {id: 'left', label: '←', name: 'Стрелка влево', icon: 'arrow-left'}, {id: 'right', label: '→', name: 'Стрелка вправо', icon: 'arrow-right'},
  {id: 'pipe', label: '|', name: 'Вертикальная черта'}, {id: 'tilde', label: '~', name: 'Тильда'}, {id: 'slash', label: '/', name: 'Косая черта'}, {id: 'dash', label: '-', name: 'Дефис'},
];
const ARROWS: Record<string, string> = {up: 'A', down: 'B', right: 'C', left: 'D'};
const CHARS: Record<string, string> = {esc: '\x1b', tab: '\t', pipe: '|', tilde: '~', slash: '/', dash: '-'};
/** What a key sends. Arrows follow the shell's «application cursor» mode (the page tells the app when it changes). */
export function keyData(id: Exclude<KeyId, 'ctrl'>, appCursor = false): string {
  if (id in ARROWS) return `\x1b${appCursor ? 'O' : '['}${ARROWS[id]}`;
  return CHARS[id] ?? '';
}
/** «Ctrl» is sticky for one character: a letter becomes its control code (Ctrl+C is 0x03), a few punctuation marks too; anything else passes unchanged. Only the first character is changed. */
export function applyCtrl(data: string): string {
  if (!data) return data;
  const first = data[0], code = first.charCodeAt(0);
  let out: string | null = null;
  if (code >= 97 && code <= 122) out = String.fromCharCode(code - 96);
  else if (code >= 65 && code <= 90) out = String.fromCharCode(code - 64);
  else if (first === ' ' || first === '@') out = '\0';
  else if (code >= 91 && code <= 95) out = String.fromCharCode(code - 64);
  else if (first === '?') out = '\x7f';
  return (out ?? first) + data.slice(1);
}
export const CTRL_C = '\x03';

// ----------------------------------------------------------------------------- font

export type FontStep = {id: 'small' | 'normal' | 'large'; label: string; sp: number};
/** Three steps; 13 sp is the usual one. The size sent to the page follows the system font scale, so columns shrink with it. */
export const FONT_STEPS: readonly FontStep[] = [{id: 'small', label: 'Мелкий', sp: 11}, {id: 'normal', label: 'Обычный', sp: 13}, {id: 'large', label: 'Крупный', sp: 16}];
export const fontPx = (step: FontStep['id'], fontScale = 1) => Math.round((FONT_STEPS.find(item => item.id === step)?.sp ?? 13) * Math.min(Math.max(fontScale, 1), 2) * 10) / 10;
let rememberedFont: FontStep['id'] = 'normal';
export const rememberedFontStep = () => rememberedFont;
export const rememberFontStep = (step: FontStep['id']) => {rememberedFont = step;};

// ----------------------------------------------------------------------------- colours

export type TerminalTheme = {background: string; foreground: string; cursor: string; cursorAccent: string; selectionBackground: string; black: string; red: string; green: string; yellow: string; blue: string; magenta: string; cyan: string; white: string;
  brightBlack: string; brightRed: string; brightGreen: string; brightYellow: string; brightBlue: string; brightMagenta: string; brightCyan: string; brightWhite: string};
/** The 16 ANSI colours on the app's own ground: Gora blue for «blue», zinc for the greys, light and dark. */
export function terminalTheme(dark: boolean, p: {bg: string; ink: string; accent: string; accentSoft: string}): TerminalTheme {
  const base = {background: p.bg, foreground: p.ink, cursor: p.accent, cursorAccent: p.bg, selectionBackground: dark ? '#2F3F8F' : '#C9D4FF'};
  return dark
    ? {...base, black: '#33363C', red: '#E5484D', green: '#4CC38A', yellow: '#E0A93B', blue: '#4F70FF', magenta: '#C17CF0', cyan: '#4FC1D8', white: '#C9CBD1',
      brightBlack: '#666970', brightRed: '#FF7A7E', brightGreen: '#7EE2A8', brightYellow: '#F4C86A', brightBlue: '#8AA2FF', brightMagenta: '#D8A4FA', brightCyan: '#86DCEC', brightWhite: '#F2F3F5'}
    : {...base, black: '#09090B', red: '#DC2626', green: '#16A34A', yellow: '#B45309', blue: '#0034FF', magenta: '#9333EA', cyan: '#0E7490', white: '#71717A',
      brightBlack: '#9A9AA3', brightRed: '#EF4444', brightGreen: '#22C55E', brightYellow: '#D97706', brightBlue: '#3D5CFF', brightMagenta: '#A855F7', brightCyan: '#0891B2', brightWhite: '#52525B'};
}

// ----------------------------------------------------------------------------- the stream

/** What `terminal.stream` sends: output with the count of characters the session had written at its end, the shell's exit, and «no live session behind this pane». */
export type StreamEvent = {type: 'data'; data: string; end?: number} | {type: 'exit'; exitCode?: number; signal?: number} | {type: 'gone'};
export function parseStreamEvent(raw: unknown): StreamEvent | null {
  const event = raw as {type?: unknown; data?: unknown; end?: unknown; exitCode?: unknown; signal?: unknown} | null;
  if (!event || typeof event !== 'object') return null;
  if (event.type === 'data' && typeof event.data === 'string') return {type: 'data', data: event.data, ...(typeof event.end === 'number' ? {end: event.end} : {})};
  if (event.type === 'exit') return {type: 'exit', ...(typeof event.exitCode === 'number' ? {exitCode: event.exitCode} : {}), ...(typeof event.signal === 'number' ? {signal: event.signal} : {})};
  if (event.type === 'gone') return {type: 'gone'};
  return null;
}
/**
 * The stream is subscribed before `createOrAttach` answers, so a chunk can already be inside the snapshot. A chunk carries `end` (characters
 * written when it ended), the snapshot carries `offset`: keep only what lies beyond. Null when the chunk is entirely inside. Without the numbers
 * (an older server) the chunk is kept as it is.
 */
export function trimToOffset(data: string, end: number | undefined, offset: number | undefined): string | null {
  if (end === undefined || offset === undefined) return data;
  if (end <= offset) return null;
  const start = end - data.length;
  return start >= offset ? data : data.slice(offset - start);
}
/** After a dropped link: what the server wrote since the phone's last character `end`, cut from the new snapshot's tail; null when the snapshot is too short or the counters restarted (then the screen is redrawn whole). */
export function missedSince(scrollback: string, offset: number | undefined, end: number | null): string | null {
  if (end === null || offset === undefined || offset < end) return null;
  const gap = offset - end;
  if (gap === 0) return '';
  return gap <= scrollback.length ? scrollback.slice(scrollback.length - gap) : null;
}

// ----------------------------------------------------------------------------- the session

export type Phase = 'connecting' | 'live' | 'offline' | 'ended' | 'none' | 'denied' | 'old' | 'error';
/** `asReader`: the phone was a read-only one when this phase began (a refusal then means no access at all, not «become a reader»). */
export type TerminalState = {phase: Phase; asReader: boolean; error?: string};
/** What the view must do: the page draws what it is told. */
export interface TerminalSink {
  reset(): void;
  write(data: string, end?: number): void;
}
export interface TerminalDeps {
  call<T>(path: string, input: unknown, mutation?: boolean): Promise<T>;
  subscribe(path: string, input: unknown, handlers: {onData: (data: unknown) => void; onClosed: (code: string | null) => void}): Promise<() => void>;
}
export type Problem = 'offline' | 'denied' | 'failed';
export type TerminalOptions = {projectId: string; path: string; /** asked each time: the role can change while the page is open */ canWrite: () => boolean; deps: TerminalDeps; sink: TerminalSink; onState: (state: TerminalState) => void; onProblem?: (problem: Problem) => void;
  retryMs?: number; ackMs?: number; resizeMs?: number; cols?: number; rows?: number};

const classify = (error: unknown): Problem => OFFLINE_CODES.includes(errorCode(error)) ? 'offline' : roleForbidden(error) || errorCode(error) === ROLE_FORBIDDEN ? 'denied' : 'failed';

export class TerminalSession {
  readonly paneId: string;
  private o: Required<Pick<TerminalOptions, 'retryMs' | 'ackMs' | 'resizeMs'>> & TerminalOptions;
  private phase: Phase = 'connecting';
  private off: (() => void) | null = null;
  private disposed = false;
  private attaching = false;
  private buffering: StreamEvent[] | null = null;
  private snapshotOffset: number | undefined;
  private lastEnd: number | null = null;
  private cols: number; private rows: number;
  private sentSize = '';
  private outbox = ''; private sending = false;
  private ackTimer: ReturnType<typeof setTimeout> | null = null; private ackEnd = 0; private ackSent = -1;
  private retryTimer: ReturnType<typeof setTimeout> | null = null; private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  private subscriptionVersion = 0;

  constructor(options: TerminalOptions) {
    this.o = {retryMs: 3000, ackMs: 80, resizeMs: 150, ...options};
    this.paneId = terminalPane(options.projectId);
    this.cols = options.cols ?? 80; this.rows = options.rows ?? 24;
  }

  get state(): Phase {return this.phase;}
  private set(phase: Phase, error?: string) {if (this.disposed) return; this.phase = phase; this.o.onState({phase, asReader: !this.o.canWrite(), ...(error ? {error} : {})});}

  /** First entry or a retry: subscribe, then create or attach, then draw the snapshot and what came meanwhile. */
  async start(): Promise<void> {
    if (this.disposed || this.attaching) return;
    this.attaching = true;
    if (this.retryTimer) {clearTimeout(this.retryTimer); this.retryTimer = null;}
    const again = this.lastEnd !== null;
    if (!again) this.set('connecting');
    try {
      await this.subscribe();
      if (this.o.canWrite()) {
        const attach = await this.createOrAttach();
        if (this.disposed) return;
        this.draw(attach, again);
      } else {
        const early = this.buffering ?? [];
        this.buffering = null;
        if (!again) this.o.sink.reset();
        this.lastEnd = this.lastEnd ?? 0;
        if (this.phase === 'connecting' || this.phase === 'offline') this.set('live');
        for (const event of early) this.receive(event);
      }
    } catch (failure) {
      this.cancelSubscription();
      this.fail(failure);
    } finally {
      this.attaching = false;
    }
  }

  private fail(failure: unknown) {
    if (this.disposed) return;
    if (procedureMissing(failure)) {this.set('old'); return;}
    const kind = classify(failure);
    if (kind === 'denied') {this.set('denied'); return;}
    if (kind === 'offline') {this.goOffline(); return;}
    this.set('error');
  }

  private goOffline() {
    if (this.disposed) return;
    this.cancelSubscription();
    this.set('offline');
    if (!this.retryTimer) this.retryTimer = setTimeout(() => {this.retryTimer = null; void this.start();}, this.o.retryMs);
  }

  private async subscribe() {
    this.cancelSubscription();
    const version = ++this.subscriptionVersion;
    this.buffering = [];
    const off = await this.o.deps.subscribe('terminal.stream', terminalPane(this.o.projectId), {
      onData: raw => {if (version !== this.subscriptionVersion) return; const event = parseStreamEvent(raw); if (event) this.receive(event);},
      onClosed: () => {if (version !== this.subscriptionVersion || this.disposed) return; this.off = null; this.goOffline();},
    });
    if (version !== this.subscriptionVersion || this.disposed) {off(); return;}
    this.off = off;
  }
  private cancelSubscription() {
    this.subscriptionVersion++;
    const off = this.off; this.off = null;
    if (off) {try {off();} catch {/* closed already */}}
  }

  private async createOrAttach(): Promise<TerminalAttach> {
    let cwd = this.o.path;
    try {
      const own = await this.o.deps.call<string | null>('terminal.getWorkspaceCwd', terminalPane(this.o.projectId), false);
      if (typeof own === 'string' && own) cwd = own;
    } catch {/* the server answers null today; the project's own folder is the start */}
    return this.o.deps.call<TerminalAttach>('terminal.createOrAttach', {paneId: this.paneId, scopeKey: this.paneId, cols: this.cols, rows: this.rows, ...(cwd ? {cwd} : {}), historyChars: HISTORY_CHARS}, true);
  }

  private draw(attach: TerminalAttach, again: boolean) {
    const text = attach.scrollback || attach.serializedState || '';
    const missed = again ? missedSince(attach.scrollback ?? '', attach.offset, this.lastEnd) : null;
    if (missed !== null) {if (missed) this.o.sink.write(missed);} else {this.o.sink.reset(); if (text) this.o.sink.write(text);}
    this.snapshotOffset = attach.offset;
    this.lastEnd = attach.offset ?? this.lastEnd ?? 0;
    // «gone» and «exit» that came before the snapshot describe the session that was there before this attach: only the output counts.
    const early = (this.buffering ?? []).filter(event => event.type === 'data');
    this.buffering = null;
    this.set('live');
    this.sentSize = `${this.cols}x${this.rows}`;
    for (const event of early) this.receive(event);
  }

  private receive(event: StreamEvent) {
    if (this.buffering) {this.buffering.push(event); return;}
    if (event.type === 'exit') {this.set('ended'); return;}
    if (event.type === 'gone') {this.set(this.o.canWrite() ? 'ended' : 'none'); return;}
    let data: string | null = event.data;
    if (this.snapshotOffset !== undefined) {
      data = trimToOffset(event.data, event.end, this.snapshotOffset);
      if (event.end === undefined || event.end > this.snapshotOffset) this.snapshotOffset = undefined;
      if (data === null) return;
    }
    if (this.phase !== 'live') this.set('live');
    this.lastEnd = event.end ?? (this.lastEnd ?? 0) + data.length;
    this.o.sink.write(data, this.lastEnd);
  }

  /** The page parsed output up to `end`: tell the server (it brakes the shell when the phone falls behind). A query, never a write: a read-only phone sends it too. */
  confirmed(end: number) {
    if (this.disposed || end <= this.ackEnd) return;
    this.ackEnd = end;
    if (this.ackTimer) return;
    this.ackTimer = setTimeout(() => {
      this.ackTimer = null;
      if (this.disposed || this.ackEnd === this.ackSent) return;
      const sent = this.ackEnd; this.ackSent = sent;
      this.o.deps.call('terminal.ack', {paneId: this.paneId, end: sent}, false).catch(() => {/* the next confirmation tries again */});
    }, this.o.ackMs);
  }

  /** Keys and text, in order and coalesced while one call is in flight. False when nothing was sent (the screen says why). */
  write(data: string): Problem | 'ok' | 'ended' {
    if (!data) return 'ok';
    if (!this.o.canWrite()) return 'denied';
    if (this.phase === 'offline' || this.phase === 'connecting') return 'offline';
    if (this.phase !== 'live') return 'ended';
    this.outbox += data;
    if (!this.sending) void this.pump();
    return 'ok';
  }
  private async pump() {
    this.sending = true;
    try {
      while (this.outbox && !this.disposed) {
        const data = this.outbox; this.outbox = '';
        try {await this.o.deps.call('terminal.write', {paneId: this.paneId, data}, true);}
        catch (failure) {
          this.outbox = '';
          const kind = classify(failure);
          this.o.onProblem?.(kind);
          if (kind === 'offline') this.goOffline();
        }
      }
    } finally {this.sending = false;}
  }

  /** The page's size changed (keyboard, rotation, font): sent after a pause, and only when it differs from the last one the server has. */
  resize(cols: number, rows: number) {
    if (cols < 2 || rows < 1) return;
    this.cols = cols; this.rows = rows;
    if (!this.o.canWrite() || this.phase !== 'live') return;
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = null;
      const key = `${this.cols}x${this.rows}`;
      if (this.disposed || this.phase !== 'live' || key === this.sentSize) return;
      this.sentSize = key;
      this.o.deps.call('terminal.resize', {paneId: this.paneId, cols: this.cols, rows: this.rows}, true).catch(failure => {this.sentSize = ''; this.o.onProblem?.(classify(failure));});
    }, this.o.resizeMs);
  }

  /** One-shot commands of the menu. Each resolves to a problem or 'ok'. */
  private async command(path: string, input: unknown): Promise<Problem | 'ok'> {
    if (!this.o.canWrite()) return 'denied';
    if (this.phase !== 'live') return this.phase === 'offline' || this.phase === 'connecting' ? 'offline' : 'failed';
    try {await this.o.deps.call(path, input, true); return 'ok';}
    catch (failure) {const kind = classify(failure); if (kind === 'offline') this.goOffline(); return kind;}
  }
  interrupt() {return this.command('terminal.signal', {paneId: this.paneId, signal: 'SIGINT'});}
  clearScrollback() {return this.command('terminal.clearScrollback', {paneId: this.paneId});}
  async kill() {const result = await this.command('terminal.kill', {paneId: this.paneId}); if (result === 'ok') this.set('ended'); return result;}

  /** «Начать заново» after the shell ended: a new session under the same pane, the screen cleared. */
  async restart() {
    if (this.disposed || !this.o.canWrite()) return;
    this.lastEnd = null; this.snapshotOffset = undefined;
    this.attaching = false;
    this.cancelSubscription();
    await this.start();
  }
  /** A tap on «Повторить» after an error. */
  retry() {this.lastEnd = null; this.attaching = false; return this.start();}

  dispose() {
    this.disposed = true;
    this.cancelSubscription();
    for (const timer of [this.ackTimer, this.retryTimer, this.resizeTimer]) if (timer) clearTimeout(timer);
    this.ackTimer = this.retryTimer = this.resizeTimer = null;
  }
}

// ----------------------------------------------------------------------------- the page

/** What the page of the terminal says (assets/terminal/term.js). */
export type PageMessage =
  | {t: 'hello'} | {t: 'ready'; cols: number; rows: number} | {t: 'input'; data: string} | {t: 'resize'; cols: number; rows: number} | {t: 'written'; end: number}
  | {t: 'mode'; appCursor: boolean} | {t: 'selection'; text: string; x?: number; y?: number} | {t: 'dump'; id: number; text: string; lines: number} | {t: 'haptic'};
export function parsePageMessage(raw: unknown): PageMessage | null {
  let value: unknown = raw;
  if (typeof raw === 'string') {try {value = JSON.parse(raw);} catch {return null;}}
  const m = value as Record<string, unknown> | null;
  if (!m || typeof m !== 'object') return null;
  const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  switch (m.t) {
    case 'hello': return {t: 'hello'};
    case 'ready': case 'resize': return num(m.cols) && num(m.rows) ? {t: m.t, cols: m.cols, rows: m.rows} : null;
    case 'input': return typeof m.data === 'string' ? {t: 'input', data: m.data} : null;
    case 'written': return num(m.end) ? {t: 'written', end: m.end} : null;
    case 'mode': return {t: 'mode', appCursor: m.appCursor === true};
    case 'selection': return {t: 'selection', text: typeof m.text === 'string' ? m.text : '', ...(num(m.x) ? {x: m.x} : {}), ...(num(m.y) ? {y: m.y} : {})};
    case 'dump': return num(m.id) && typeof m.text === 'string' ? {t: 'dump', id: m.id, text: m.text, lines: num(m.lines) ? m.lines : 0} : null;
    case 'haptic': return {t: 'haptic'};
    default: return null;
  }
}

/**
 * Output arrives in many small pieces; the page gets them joined every `ms` milliseconds, in pieces of at most `max` characters
 * (one injected script per piece), each carrying the `end` of its last character for the acknowledgement.
 */
export function createWriteBatcher(flush: (data: string, end: number | undefined) => void, ms = 16, max = 48000) {
  let data = '', end: number | undefined, timer: ReturnType<typeof setTimeout> | null = null;
  const run = () => {
    timer = null;
    while (data) {
      const piece = data.slice(0, max); data = data.slice(max);
      flush(piece, data ? undefined : end);
    }
    end = undefined;
  };
  return {
    push(chunk: string, chunkEnd?: number) {data += chunk; if (chunkEnd !== undefined) end = chunkEnd; if (!timer) timer = setTimeout(run, ms);},
    flushNow() {if (timer) {clearTimeout(timer); run();}},
    clear() {if (timer) clearTimeout(timer); timer = null; data = ''; end = undefined;},
  };
}
