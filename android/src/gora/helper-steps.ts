import {createContext, useContext, useEffect, useRef, useState} from 'react';
import {call} from '../native';
import {callOptional} from './capabilities';
import {isRow, targetOf, toolKind, toolTitle, unwrapInput, unwrapOutput, type ToolStep} from './tool-steps';
import {timelineFromEvents, type ActivityEvent, type TimelinePart} from './helper-timeline';

/**
 * The step view of a helper: `subagents.runActivity(runId)` (events of a managed subagent run, any engine) turned into the rows the chat
 * already draws, and `subagents.taskRuns(chatId, subChatId)` (the engine each Task call of a chat runs on). A server without either procedure
 * gives nothing, and the phone shows nothing new — never an error.
 */
export const RUN_ACTIVITY = 'subagents.runActivity';
export const TASK_RUNS = 'subagents.taskRuns';
export const ACTIVITY_POLL_MS = 5000;
/** A long run is asked for its last events only (a server that knows `tail` cuts there; one that does not sends all, and the phone keeps the same tail). */
export const ACTIVITY_TAIL = 300;
/** After a failed load (a frame over the limit, a bad network) the next ask is smaller. */
export const ACTIVITY_TAIL_SMALL = 60;
export const ACTIVITY_BACKOFF_MAX_MS = 60000;
/** Wait after the n-th failure in a row: the poll interval, doubled each time, up to a minute. */
export const backoffMs = (failures: number) => failures <= 0 ? ACTIVITY_POLL_MS : Math.min(ACTIVITY_POLL_MS * 2 ** (failures - 1), ACTIVITY_BACKOFF_MAX_MS);

export type HelperActivity = {
  runId: string; agentName?: string | null; taskTitle?: string | null; provider: string; model?: string | null; effort?: string | null;
  status: string; finished: boolean; events: ActivityEvent[];
};
export type TaskRun = {runId: string; taskKey: string; provider: string; model?: string | null; effort?: string | null; startedAt: number};

/** One tool part of the timeline as a step of the chat's action log (the rows and the step sheet draw it unchanged). */
export function stepOfPart(part: Record<string, unknown>, index: number, live: boolean): ToolStep {
  const name = String(part.type ?? 'tool-Tool').replace(/^tool-/u, ''), kind = toolKind(name), state = String(part.state ?? '');
  const input = unwrapInput(part.input), output = unwrapOutput(part.output);
  const status: ToolStep['status'] = state === 'output-error' ? 'error' : state === 'output-available' ? 'done' : live ? 'running' : 'interrupted';
  const error = status === 'error' ? (typeof part.errorText === 'string' && part.errorText !== 'error' ? part.errorText : typeof output === 'string' ? output : 'Ошибка') : null;
  const id = String(part.toolCallId ?? `step${index}`);
  return {id, name, label: toolTitle(name), brief: targetOf(kind, name, input), index, kind, status, state, ok: status === 'done' ? true : status === 'running' ? undefined : false, scope: 'sub', input, output: status === 'error' ? undefined : output, error, part: -1};
}

export type HelperView = {steps: ToolStep[]; thinking: string; answer: string; live: boolean};
/** The rows of a helper: tool calls in order (a call announced twice is one row), the thinking and the closing text beside them. */
export function helperView(activity: HelperActivity | null | undefined): HelperView {
  if (!activity) return {steps: [], thinking: '', answer: '', live: false};
  const live = !activity.finished;
  const parts: TimelinePart[] = timelineFromEvents(Array.isArray(activity.events) ? activity.events : [], live);
  const steps = parts.flatMap(part => part.kind === 'tool' ? [part.part] : []).map((part, index) => stepOfPart(part, index, live)).filter(isRow);
  const thinking = parts.flatMap(part => part.kind === 'thinking' ? [part.text] : []).join('\n\n').trim();
  // The closing text: what the helper wrote after its last tool call.
  const lastTool = parts.map(part => part.kind).lastIndexOf('tool');
  const answer = parts.slice(lastTool + 1).flatMap(part => part.kind === 'text' ? [part.text] : []).join('\n\n').trim();
  return {steps, thinking, answer, live};
}

/** loading: nothing yet; `activity` null: the run has no live record (it ended before a restart); `missing`: this server has no step view. */
export type ActivityState = {loading: boolean; activity: HelperActivity | null; missing: boolean; failed: boolean};

/** Loads the run's activity when `runId` is set, and every 5 s while it is live (`finished` stops the poll). */
export function useHelperActivity(runId: string | null, active = true): ActivityState & {reload: () => void} {
  const [state, setState] = useState<ActivityState>({loading: !!runId, activity: null, missing: false, failed: false});
  const finished = useRef(false), alive = useRef(true), seq = useRef(0), failures = useRef(0), tail = useRef(ACTIVITY_TAIL), nextAt = useRef(0);
  useEffect(() => {alive.current = true; return () => {alive.current = false;};}, []);
  const load = useRef(async () => {});
  load.current = async () => {
    if (!runId) return;
    const ticket = ++seq.current;
    const result = await callOptional(call, RUN_ACTIVITY, {runId, tail: tail.current}, false);
    if (!alive.current || ticket !== seq.current) return;
    if (result.ok) {
      const value = result.value as HelperActivity | null | undefined;
      const activity = value && typeof value === 'object' && Array.isArray(value.events) ? (value.events.length > ACTIVITY_TAIL ? {...value, events: value.events.slice(-ACTIVITY_TAIL)} : value) : null;
      failures.current = 0; nextAt.current = 0;
      finished.current = !activity || activity.finished === true;
      setState({loading: false, activity, missing: false, failed: false});
    } else if (result.missing) {finished.current = true; setState({loading: false, activity: null, missing: true, failed: false});}
    else {
      failures.current += 1; tail.current = ACTIVITY_TAIL_SMALL; nextAt.current = Date.now() + backoffMs(failures.current);
      setState(previous => ({...previous, loading: false, failed: !previous.activity}));
    }
  };
  useEffect(() => {
    finished.current = false; failures.current = 0; tail.current = ACTIVITY_TAIL; nextAt.current = 0;
    if (!runId || !active) {setState({loading: !!runId, activity: null, missing: false, failed: false}); return;}
    setState({loading: true, activity: null, missing: false, failed: false});
    void load.current();
    const timer = setInterval(() => {if (!finished.current && Date.now() >= nextAt.current) void load.current();}, ACTIVITY_POLL_MS);
    return () => clearInterval(timer);
  }, [runId, active]);
  return {...state, reload: () => void load.current()};
}

/* ───────────── the engine of a Task call ───────────── */
/** The run a Task call started: a key reused by a later call matches the run that started nearest to the row; several runs under one key and no time: none. */
export function pickTaskRun(runs: readonly TaskRun[] | null | undefined, key: unknown, startedAt: number | null): TaskRun | null {
  if (!runs || typeof key !== 'string' || !key) return null;
  const same = runs.filter(run => run.taskKey === key);
  if (!same.length) return null;
  if (startedAt === null) return new Set(same.map(run => run.runId)).size === 1 ? same[0] : null;
  return same.reduce((a, b) => Math.abs(b.startedAt - startedAt) < Math.abs(a.startedAt - startedAt) ? b : a);
}
/** The idempotency key the Gora Task tool carries in its input. */
export const taskKeyOf = (step: Pick<ToolStep, 'kind' | 'input'> | null | undefined): string | null => {
  if (!step || step.kind !== 'agent' || !step.input || typeof step.input !== 'object') return null;
  const key = (step.input as {idempotencyKey?: unknown}).idempotencyKey;
  return typeof key === 'string' && key ? key : null;
};

export const TaskRunsContext = createContext<{chatId: string; subChatId: string} | null>(null);
const TTL = 30000, cache = new Map<string, {at: number; runs: TaskRun[] | null}>(), inflight = new Map<string, Promise<TaskRun[] | null>>();
export const resetTaskRuns = () => {cache.clear(); inflight.clear();};
/** For tests and the preview: what the server would answer for this sub-chat. */
export const seedTaskRuns = (chatId: string, subChatId: string, runs: TaskRun[]) => {cache.set(`${chatId}:${subChatId}`, {at: Date.now() + 365 * 86400000, runs});};
/** The Task runs of a sub-chat, one request for every Task row of the chat; null when the server cannot say (no procedure, a failure). */
export function loadTaskRuns(chatId: string, subChatId: string, fresh = false): Promise<TaskRun[] | null> {
  const key = `${chatId}:${subChatId}`, hit = cache.get(key);
  if (hit && !fresh && Date.now() - hit.at < TTL) return Promise.resolve(hit.runs);
  const pending = inflight.get(key);
  if (pending) return pending;
  const request = callOptional(call, TASK_RUNS, {chatId, subChatId}, false).then(result => {
    const runs = result.ok && Array.isArray(result.value) ? result.value as TaskRun[] : null;
    cache.set(key, {at: Date.now(), runs});
    return runs;
  }).finally(() => {inflight.delete(key);});
  inflight.set(key, request);
  return request;
}

/** The run behind a Task step of the chat (its engine and run id); null for any other step, an old server, or while it is not found. */
export function useTaskRun(step: ToolStep | null | undefined, startedAt: number | null = null): TaskRun | null {
  const scope = useContext(TaskRunsContext), key = taskKeyOf(step), running = step?.status === 'running';
  const [runs, setRuns] = useState<TaskRun[] | null>(() => scope && key ? cache.get(`${scope.chatId}:${scope.subChatId}`)?.runs ?? null : null);
  const chatId = scope?.chatId, subChatId = scope?.subChatId;
  const found = pickTaskRun(runs, key, startedAt);
  useEffect(() => {
    if (!chatId || !subChatId || !key) return;
    let alive = true, tries = 0;
    const once = (fresh: boolean) => loadTaskRuns(chatId, subChatId, fresh).then(value => {if (alive) setRuns(value);});
    void once(false);
    // A call that is still going may not have its run yet: ask again every 2 s, up to half a minute.
    const timer = running && !found ? setInterval(() => {if (++tries > 15) clearInterval(timer); else void once(true);}, 2000) : null;
    return () => {alive = false; if (timer) clearInterval(timer);};
  }, [chatId, subChatId, key, running, !!found]); // eslint-disable-line react-hooks/exhaustive-deps
  return found;
}
