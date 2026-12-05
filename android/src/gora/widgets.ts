import {useEffect} from 'react';
import {AppState, NativeEventEmitter, NativeModules} from 'react-native';
import {call, errorCode, OFFLINE} from '../native';
import {invalidate, useInvalidation} from '../api';
import {toMs} from '../screens/life/shared';
import {providerName} from '../screens/chat/models';
import {dayAgenda, onNotificationsResynced, toReminder, AGENDA_BACK_DAYS, type CalendarWire, type DueHabit, type ReminderWire} from './life';
import {ACTIVE, stepLine, type ProjectOverview, type ProjectTask, type TaskStatus} from './projects';
import {accountKey, sessionNow} from './session';
import {moduleOn, onModulesChange, type ModuleId} from './modules';

/**
 * Home-screen widgets (android/.../widgets/*.kt). Widgets never reach the server: they render a local snapshot that this module
 * publishes (`widgetsPublish`) while the app is connected — on connect/resume, after any change of tasks/reminders/calendar
 * (invalidation bus + reminder resyncs, which also cover the assistant's LIFE_TOOL results), on the agent-run poll and every 15 min.
 * Widget checkbox taps are queued natively and applied here on connect (`widgetsTakePending`); reminder Готово/Отложить go through
 * ReminderNotifications' own offline queue. Every call is a no-op without the native methods (web preview, tests, older builds).
 */
export type WidgetRun = {id: string; title: string; project: string; provider: string; status: TaskStatus; startedAt: number | null; finishedAt: number | null; step: string; chatId: string | null};
export type WidgetTask = {id: string; kind: 'card' | 'habit'; title: string; detail?: string; due?: number; overdue?: boolean; done?: boolean; boardId?: string; date?: string};
export type WidgetReminder = {id: string; title: string; notes?: string; at: number; recurring?: boolean};
export type WidgetEvent = {id: string; title: string; start: number; allDay?: boolean};
/** Snapshot v1 — the exact shape WidgetModel.kt parses. */
/** [account]: the server identity (accountKey) the rows belong to; native keeps it with the snapshot and stamps widget taps with it (B-03). */
export type WidgetSnapshot = {v: 1; at: number; account?: string; runs: WidgetRun[]; tasks: WidgetTask[]; reminders: WidgetReminder[]; events: WidgetEvent[]};
/** A queued widget checkbox tap (WidgetModel.PendingOp). */
/** [account]: whose snapshot the tap was made on (absent: queued by an older build, applied nowhere). */
export type WidgetPendingOp = {type: 'task'; kind: 'card' | 'habit'; id: string; done: boolean; date?: string; queuedAt: number; account?: string};
export type WidgetsStatus = {account?: string | null; installed: Record<'runs' | 'today' | 'mic' | 'bar' | 'reminders' | 'note', number>; showContent: boolean; publishedAt: number | null; pending: number};
/** What a widget tap asked the app to open (WidgetsBridge.launch). */
export type WidgetOpen = {target: 'app' | 'home' | 'projects' | 'task' | 'board' | 'reminders' | 'calendar' | 'note'; task?: string; chat?: string; board?: string};

type Raw = {
  widgetsPublish(json: string): Promise<void>; widgetsClear(): Promise<void>; widgetsTakePending(): Promise<string>; widgetsRestorePending(json: string): Promise<void>;
  widgetsStatus(): Promise<string>; widgetsSetShowContent(on: boolean): Promise<string>; widgetsNotify(json: string): Promise<number>;
  widgetsTakeOpen(): Promise<string | null>; assistTakePrefill(): Promise<string | null>;
};
const raw = () => NativeModules.GoraNative as (Partial<Raw> & object) | undefined;
const parse = <T,>(value: string | null | undefined, fallback: T): T => {try {return value ? JSON.parse(value) as T : fallback;} catch {return fallback;}};
let emitter: NativeEventEmitter | null = null;
function on(name: string, listener: (value: string) => void): () => void {
  if (!raw()?.widgetsPublish) return () => {};
  emitter ??= new NativeEventEmitter(raw() as never);
  const sub = emitter.addListener(name, value => {try {listener(String(value));} catch {/* ignore */}});
  return () => sub.remove();
}
const NO_STATUS: WidgetsStatus = {installed: {runs: 0, today: 0, mic: 0, bar: 0, reminders: 0, note: 0}, showContent: true, publishedAt: null, pending: 0};

/* ───────────── pure builders (unit-tested) ───────────── */
const DAY = 86400000, FINISHED_KEEP = 30 * 60000;
const FINISHED: TaskStatus[] = ['done', 'failed', 'cancelled'];
const line = (text: unknown, max = 140) => typeof text === 'string' ? (text.split('\n').find(part => part.trim()) ?? '').trim().slice(0, max) : '';
const sod = (ms: number) => {const date = new Date(ms); return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();};

function stepOf(task: ProjectTask): string {
  switch (task.status) {
    case 'needs_input': return 'Ждёт вашего ответа в чате задачи';
    case 'stalled': return 'Нет активности — откройте чат';
    case 'failed': return line(task.lastError) || 'Не удалось';
    case 'done': return line(typeof task.report === 'string' ? task.report : task.report?.summary);
    case 'cancelled': return '';
    default: return stepLine(task.currentStep) || stepLine(task.lastStep) || line(task.brief?.goal);
  }
}
/** Active orchestrator tasks plus the ones finished within 30 minutes, as widget rows. */
export function buildRuns(overview: ProjectOverview[] | null | undefined, now = Date.now()): WidgetRun[] {
  const rows: WidgetRun[] = [];
  for (const project of overview || []) for (const task of project.tasks || []) {
    const updated = toMs(task.updatedAt);
    const finished = FINISHED.includes(task.status);
    if (!ACTIVE.includes(task.status) && !(finished && updated !== null && updated >= now - FINISHED_KEEP)) continue;
    rows.push({id: task.id, title: line(task.title, 120) || 'Задача', project: project.name || '', provider: task.provider ? providerName(task.provider) : '', status: task.status,
      startedAt: toMs(task.execution?.startedAt) ?? toMs(task.createdAt), finishedAt: finished ? updated : null, step: stepOf(task), chatId: task.taskChatId || null});
  }
  return rows.slice(0, 40);
}
/** Today's board cards (due today / overdue), habits due today, open reminders of the next 7 days and events of the next 3 days. */
export function buildToday(input: {agenda?: CalendarWire[] | null; reminders?: ReminderWire[] | null; habits?: DueHabit[] | null}, now = Date.now(), on: (id: ModuleId) => boolean = () => true): Pick<WidgetSnapshot, 'tasks' | 'reminders' | 'events'> {
  const today = new Date(sod(now));
  const agenda = dayAgenda(input.agenda ?? null, today);
  const tasks: WidgetTask[] = [
    ...(on('boards') ? agenda.cards : []).slice(0, 20).map(card => ({id: card.key.replace(/^card:/, ''), kind: 'card' as const, title: card.title, due: card.due, overdue: card.overdue, boardId: card.boardId || undefined, detail: card.overdue ? undefined : 'Срок сегодня'})),
    ...(on('growth') ? input.habits || [] : []).slice(0, 10).map(habit => ({id: habit.id, kind: 'habit' as const, title: habit.name || 'Привычка', date: habit.today})),
  ];
  const reminders: WidgetReminder[] = (input.reminders || []).map(toReminder).filter(item => item.status === 'open' && item.at < now + 7 * DAY)
    .sort((a, b) => a.at - b.at).slice(0, 30).map(item => ({id: item.id, title: item.title, notes: item.notes || undefined, at: item.at, recurring: !!item.rrule || undefined}));
  const from = today.getTime(), to = from + 3 * DAY;
  const events: WidgetEvent[] = [];
  for (const item of on('calendar') ? input.agenda || [] : []) {
    if (item.kind === 'boardTask') continue;
    const start = toMs(item.startAt);
    if (start === null || start < from || start >= to) continue;
    events.push({id: String(item.sourceId ?? item.id ?? start), title: (item.title || '').trim() || 'Событие', start, allDay: item.allDay === 1 || item.allDay === true || undefined});
  }
  events.sort((a, b) => a.start - b.start);
  return {tasks, reminders, events: events.slice(0, 20)};
}
/** «Агент закончил / ждёт подтверждения / ошибка» for runs whose status changed since the previous poll (never on the first one). */
export type RunNotice = {key: string; id: string; title: string; project: string; status: TaskStatus; chatId: string | null};
export function runTransitions(previous: Map<string, TaskStatus> | null, runs: WidgetRun[]): RunNotice[] {
  if (!previous) return [];
  const notices: RunNotice[] = [];
  for (const run of runs) {
    const before = previous.get(run.id);
    if (before === run.status) continue;
    if (run.status !== 'needs_input' && run.status !== 'done' && run.status !== 'failed') continue;
    // A finished run seen for the first time (it started and ended between polls) still counts; a waiting one needs a known start.
    if (before === undefined && run.status === 'needs_input') continue;
    notices.push({key: `${run.id}:${run.status}:${run.finishedAt ?? run.startedAt ?? ''}`, id: run.id, title: run.title, project: run.project, status: run.status, chatId: run.chatId});
  }
  return notices;
}

/** B-03: a queued tap is applied only on the account it was made for. Others stay queued (kept apart) until that account is back; taps without an account are dropped. */
export function splitPending(ops: WidgetPendingOp[], account: string): {mine: WidgetPendingOp[]; apart: WidgetPendingOp[]} {
  const mine: WidgetPendingOp[] = [], apart: WidgetPendingOp[] = [];
  for (const op of ops) {
    if (!op.account) continue;
    (op.account === account ? mine : apart).push(op);
  }
  return {mine, apart};
}

/* ───────────── native calls ───────────── */
export const widgets = {
  available: () => typeof raw()?.widgetsPublish === 'function',
  status: async (): Promise<WidgetsStatus> => parse(await raw()?.widgetsStatus?.().catch(() => null), NO_STATUS),
  setShowContent: async (on: boolean): Promise<WidgetsStatus> => parse(await raw()?.widgetsSetShowContent?.(on).catch(() => null), {...NO_STATUS, showContent: on}),
  clear: () => raw()?.widgetsClear?.().catch(() => {}) ?? Promise.resolve(),
  takeOpen: async (): Promise<WidgetOpen | null> => parse<WidgetOpen | null>(await raw()?.widgetsTakeOpen?.().catch(() => null), null),
  /** A widget asked to open something while the app runs; the pending target is cleared for you. */
  onOpen(listener: (open: WidgetOpen) => void): () => void {
    return on('widgetOpen', value => {void raw()?.widgetsTakeOpen?.().catch(() => null); const open = parse<WidgetOpen | null>(value, null); if (open?.target) listener(open);});
  },
};
/**
 * Overlay prefill contract: a widget chip (Напомнить / Задача / Позвонить / «Заметка: ») opens the assistant overlay listening
 * (launch kind 'wake', same as the wake word) and leaves a prompt prefix here: «Напомни », «Добавь задачу: », «Позвони », «Заметка: ».
 * The overlay calls this once right after `voiceTurn.takeLaunch()`; null = plain mic. Read once, expires 60 s after the tap.
 */
export const takeWidgetPrefill = async (): Promise<string | null> => {try {return (await raw()?.assistTakePrefill?.()) ?? null;} catch {return null;}};
/** 2.0.0-beta.13: a prefill arrived while the overlay is already open (call takeWidgetPrefill then). */
export const onWidgetPrefill = (listener: () => void) => on('assistPrefill', () => listener());

/* ───────────── sync engine ───────────── */
type Part<T> = {value: T; at: number};
const parts: {runs?: Part<WidgetRun[]>; today?: Part<Pick<WidgetSnapshot, 'tasks' | 'reminders' | 'events'>>} = {};
let statuses: Map<string, TaskStatus> | null = null;
/** The account `parts` and the native snapshot were verified for (B-03): another one resets both before anything is published. */
let partsAccount = '';
let installed: {at: number; data: number} | null = null;
const connected = () => sessionNow().phase === 'connected';

/** Data widgets on the home screen (cached for a minute); publishing is skipped when there are none. */
async function dataWidgets(): Promise<number> {
  if (installed && Date.now() - installed.at < 60000) return installed.data;
  const status = await widgets.status();
  const data = status.installed.runs + status.installed.today + status.installed.reminders;
  installed = {at: Date.now(), data};
  return data;
}
async function write() {
  const runs = parts.runs, today = parts.today;
  if (!runs && !today) return;
  const at = Math.min(runs?.at ?? Infinity, today?.at ?? Infinity);
  const snapshot: WidgetSnapshot = {v: 1, at, account: partsAccount || undefined, runs: runs?.value ?? [], tasks: today?.value.tasks ?? [], reminders: today?.value.reminders ?? [], events: today?.value.events ?? []};
  await raw()?.widgetsPublish?.(JSON.stringify(snapshot)).catch(() => {});
}
async function refreshRuns(): Promise<WidgetRun[] | null> {
  try {
    const runs = buildRuns(await call<ProjectOverview[]>('projectOrchestrator.overview'));
    parts.runs = {value: runs, at: Date.now()};
    const notices = runTransitions(statuses, runs);
    statuses = new Map(runs.map(run => [run.id, run.status]));
    if (notices.length) void raw()?.widgetsNotify?.(JSON.stringify(notices)).catch(() => 0);
    return runs;
  } catch {return null;}
}
async function refreshToday() {
  const now = Date.now(), from = sod(now);
  // A module that is off is not asked and not published (the reminders are core).
  const [agenda, reminders, habits] = await Promise.allSettled([
    moduleOn('calendar') || moduleOn('boards') ? call<CalendarWire[]>('calendar.entriesList', {from: from - AGENDA_BACK_DAYS * DAY, to: from + 3 * DAY - 1}) : Promise.resolve<CalendarWire[]>([]),
    call<ReminderWire[]>('reminders.list', {}),
    moduleOn('growth') ? call<DueHabit[]>('habits.dueToday') : Promise.resolve<DueHabit[]>([]),
  ]);
  if (agenda.status === 'rejected' && reminders.status === 'rejected' && habits.status === 'rejected') return;
  const previous = parts.today?.value;
  const value = buildToday({agenda: agenda.status === 'fulfilled' ? agenda.value : null, reminders: reminders.status === 'fulfilled' ? reminders.value : null, habits: habits.status === 'fulfilled' ? habits.value : null}, now, moduleOn);
  // A failed source keeps its previous rows instead of emptying the widget.
  if (previous) {
    if (agenda.status === 'rejected') {value.events = previous.events; value.tasks = [...previous.tasks.filter(task => task.kind === 'card'), ...value.tasks.filter(task => task.kind === 'habit')];}
    if (habits.status === 'rejected') value.tasks = [...value.tasks.filter(task => task.kind === 'card'), ...previous.tasks.filter(task => task.kind === 'habit')];
    if (reminders.status === 'rejected') value.reminders = previous.reminders;
  }
  parts.today = {value, at: now};
}
const TRANSIENT = [...OFFLINE, 'LOCKED', 'RATE_LIMITED', 'SESSION_BUSY', 'BUSY'];
/** Applies checkbox taps made on the widget while the app was locked. Returns how many reached the server. */
export async function flushWidgetActions(): Promise<number> {
  if (!raw()?.widgetsTakePending || !connected()) return 0;
  const account = accountKey(sessionNow());
  const {mine, apart} = splitPending(parse<WidgetPendingOp[]>(await raw()!.widgetsTakePending!().catch(() => '[]'), []), account);
  if (!mine.length && !apart.length) return 0;
  const retry: WidgetPendingOp[] = [...apart];
  let applied = 0;
  for (const op of mine) {
    try {
      if ((op.kind === 'card' && !moduleOn('boards')) || (op.kind === 'habit' && !moduleOn('growth'))) continue;
      if (op.kind === 'card') await call('boards.tasksUpdate', {id: op.id, completed: op.done ? 1 : 0}, true);
      else if (op.kind === 'habit' && op.date) await call(op.done ? 'habits.logCompletion' : 'habits.undoCompletion', {habitId: op.id, date: op.date}, true);
      else continue;
      applied++;
    } catch (failure) {if (TRANSIENT.includes(errorCode(failure))) retry.push(op);}
  }
  if (retry.length) await raw()?.widgetsRestorePending?.(JSON.stringify(retry)).catch(() => {});
  if (applied) invalidate('boards', 'habits', 'calendar');
  return applied;
}
/** B-03/A-11: the first publish for an account drops what another account left (JS rows, visible snapshot, taps queued for it). */
async function bindAccount() {
  const account = accountKey(sessionNow());
  if (!account || partsAccount === account) return;
  parts.runs = undefined; parts.today = undefined; statuses = null; installed = null;
  const stored = (await widgets.status()).account;
  if (stored && stored !== account) await widgets.clear();
  partsAccount = account;
}
let publishing: Promise<void> | null = null, again = false;
/** Fetches everything the widgets show and publishes it. Coalesces concurrent calls; never throws. */
export function publishWidgets(): Promise<void> {
  if (publishing) {again = true; return publishing;}
  publishing = (async () => {
    do {
      again = false;
      try {
        if (!connected() || !widgets.available()) return;
        await bindAccount();
        await flushWidgetActions();
        if (!(await dataWidgets())) {await refreshRuns(); continue;}
        await Promise.all([refreshRuns(), refreshToday()]);
        await write();
      } catch {/* the next trigger retries */}
    } while (again);
  })().finally(() => {publishing = null;});
  return publishing;
}
let debounce: ReturnType<typeof setTimeout> | null = null;
/** Something changed (task toggled, reminder edited, assistant action): publish shortly, once. */
export function widgetsChanged(delay = 1200) {
  if (!widgets.available()) return;
  if (debounce) clearTimeout(debounce);
  debounce = setTimeout(() => {debounce = null; void publishWidgets();}, delay);
}
const TOPICS = ['reminders', 'tasks', 'projects', 'calendar', 'boards', 'habits'];

/**
 * Mount once at the app root with the session phase. While connected: publish on connect/resume, on changes, every 15 min, and poll
 * agent runs (30 s while any is active, else every 2 min) for the runs widget and the finish/approval notifications. Unpaired (no saved
 * connection left, e.g. «Отключить этот телефон» or a revoked device): the cache is cleared so nothing private stays on the home screen.
 */
export function useWidgetSync(phase: string, enrollments: number) {
  const live = phase === 'connected';
  useInvalidation(TOPICS, () => {if (live) widgetsChanged();});
  // A module turned on or off changes what the widgets may show: publish again.
  useEffect(() => onModulesChange(() => {if (live) widgetsChanged(300);}), [live]);
  // Unpaired, or the server refused this device (revoked): nothing of that account may stay in JS or on the home screen.
  useEffect(() => {if ((phase === 'notEnrolled' && enrollments === 0) || phase === 'denied') {parts.runs = undefined; parts.today = undefined; statuses = null; partsAccount = ''; void widgets.clear();}}, [phase, enrollments]);
  useEffect(() => {
    if (!live || !widgets.available()) return;
    void publishWidgets();
    const resume = AppState.addEventListener('change', state => {if (state === 'active') {installed = null; void publishWidgets();}});
    const full = setInterval(() => void publishWidgets(), 15 * 60000);
    let tick = 0;
    const poll = setInterval(() => {
      tick++;
      const active = parts.runs?.value.some(run => ACTIVE.includes(run.status)) ?? false;
      if (!active && tick % 4 !== 0) return;
      void refreshRuns().then(async runs => {if (runs && await dataWidgets()) await write();});
    }, 30000);
    // Immediately, not via setTimeout: React Native pauses JS timers while the app is in the background, and widget taps happen there.
    const offPending = on('widgetsPending', () => {installed = null; void publishWidgets();});
    const offResync = onNotificationsResynced(() => widgetsChanged());
    return () => {resume.remove(); clearInterval(full); clearInterval(poll); offPending(); offResync(); if (debounce) {clearTimeout(debounce); debounce = null;}};
  }, [live]);
}
