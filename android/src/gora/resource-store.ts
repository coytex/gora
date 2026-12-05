import {AppState} from 'react-native';
import {errorCode, errorText} from '../native';
import {animateLayout} from '../motion';
import {ApiError} from './contracts';
import {REQUEST_TIMEOUT} from './deadline';
import {noteForbidden, roleForbidden, type RoleForbidden} from './device-access';

/**
 * Shared read store (fix wave 2026-12-02, cause 1: «request storm»).
 *
 * Every screen of the navigation stack stays mounted, and each used to own a private copy of the same resource: one tap meant 18 x
 * `projectOrchestrator.overview` (91 KB), 3 x `tasks` (500 KB) ... before the chat's own page was answered. Now one entry per
 * (account, path):
 *  - concurrent consumers share ONE request (single flight) and one result; the entry keeps the last good data (stale-while-revalidate);
 *  - a short TTL per hot path: a screen that mounts while the data is young shows it and asks nothing;
 *  - ONE poll per entry, at the shortest interval of the consumers that are on top (never for a screen below another, a hidden tab or a
 *    backgrounded app: those only mark the entry stale and refresh when they become active);
 *  - `invalidate()` bursts become one reload per entry per INVALIDATE_MS;
 *  - background reads are queued: at most BACKGROUND_SLOTS run at once in JS (visible, user-started loads get one more slot), so the
 *    calls of an opened chat, a send or a run (they never go through here) always meet a free connection and a quiet tunnel;
 *  - every read has a deadline and keeps the last good data on failure, with an error state.
 */
export const INVALIDATE_MS = 500;
export const BACKGROUND_SLOTS = 2;
export const TOTAL_SLOTS = 3;
/** Own clock of one read (the bridge's is 60 s, call() has 70 s: a slot must not be held that long by a stalled read). */
export const RESOURCE_TIMEOUT_MS = 30000;
/** After the app comes back, entries older than this are read again (younger ones are fine). */
export const FOREGROUND_STALE_MS = 10000;
const MAX_ENTRIES = 200;

/** Per procedure: how long an answer counts as fresh for a screen that mounts, and the shortest poll a consumer may get. */
export type Policy = {ttl: number; minPoll: number; /** least time between two reloads that `invalidate` asks for (a busy server sends events all the time) */ gap: number};
const DEFAULT_POLICY: Policy = {ttl: 0, minPoll: 0, gap: 0};
const HOT: Record<string, Policy> = {
  'projectOrchestrator.overview': {ttl: 10000, minPoll: 30000, gap: 3000},
  'projectOrchestrator.tasks': {ttl: 8000, minPoll: 30000, gap: 3000},
  'projects.list': {ttl: 20000, minPoll: 60000, gap: 3000},
  'projectOrchestrator.taskForChat': {ttl: 4000, minPoll: 5000, gap: 1000},
  'runs.listActive': {ttl: 4000, minPoll: 8000, gap: 1500},
  'projectOrchestrator.headlessRuns': {ttl: 4000, minPoll: 8000, gap: 1500},
  'subagents.activeRuns': {ttl: 4000, minPoll: 8000, gap: 1500},
};
export const procedureOf = (path: string) => {const at = path.indexOf('?'); return at < 0 ? path : path.slice(0, at);};
export const policyOf = (path: string): Policy => HOT[procedureOf(path)] ?? DEFAULT_POLICY;

/**
 * Light shapes (server wave 2, `slim: true`): the lists and the overview the phone polls drop the brief's body, the report body and the
 * rest of `execution` (tasks 500 KB -> 148 KB). The phone reads `brief.goal`, `report.summary` and the run ids only. An older server that
 * rejects the unknown key answers BAD_REQUEST: that call is repeated in the old shape and the phone stops asking for the light one.
 */
const SLIM = new Set(['projectOrchestrator.overview', 'projectOrchestrator.tasks', 'projectOrchestrator.taskForChat']);
let slimSupport: 'unknown' | 'yes' | 'no' = 'unknown';
export const slimState = () => slimSupport;
export function slimPath(path: string): string | null {
  const procedure = procedureOf(path);
  if (!SLIM.has(procedure)) return null;
  try {
    const at = path.indexOf('?');
    const input = at < 0 ? {} : JSON.parse(path.slice(at + 1));
    return input && typeof input === 'object' && !Array.isArray(input) ? `${procedure}?${JSON.stringify({...input, slim: true})}` : null;
  } catch {return null;}
}
const inputRejected = (failure: unknown) => /^(BAD_REQUEST|HTTP_400|HTTP_422|UNPROCESSABLE_CONTENT|INVALID_INPUT|PROCEDURE_MISSING)$/.test(errorCode(failure));
function lightRead(request: Request, path: string): Promise<unknown> {
  const light = slimSupport === 'no' ? null : slimPath(path);
  if (!light) return request(path);
  return request(light).then(value => {slimSupport = 'yes'; return value;}, failure => {
    if (!inputRejected(failure)) throw failure;
    slimSupport = 'no';
    return request(path);
  });
}

/** CRM spoke HTTP statuses; Gora's native layer answers codes. Map the "gone/denied" ones onto the same numbers. */
const STATUS: Record<string, number> = {UNAUTHORIZED: 401, FORBIDDEN: 403, DEVICE_ROLE_FORBIDDEN: 403, NOT_FOUND: 404, ITEM_NOT_FOUND: 404, CHAT_NOT_FOUND: 404, SUBCHAT_NOT_FOUND: 404, TASK_NOT_FOUND: 404, GOAL_NOT_FOUND: 404, SPACE_NOT_FOUND: 404, FOLDER_NOT_FOUND: 404};
export function httpStatus(error: unknown): number {
  const code = errorCode(error);
  const match = /HTTP_(\d{3})/.exec(code); if (match) return Number(match[1]);
  return STATUS[code] ?? 0;
}
/** Statuses meaning the data is no longer ours to show (revoked access, deleted object). */
export const DENIED = [401, 403, 404, 410];

/* ───────────── the queue of background reads ───────────── */
type Job = {user: boolean; task: (release: () => void) => Promise<unknown>; settle?: [(value: unknown) => void, (failure: unknown) => void]};
const queue: Job[] = [];
let running = 0, runningBackground = 0, started = 0, peakRunning = 0, peakBackground = 0;
const free = (user: boolean) => running < TOTAL_SLOTS && (user || runningBackground < BACKGROUND_SLOTS);
function launch(job: Job): Promise<unknown> {
  running++; started++; if (!job.user) runningBackground++;
  peakRunning = Math.max(peakRunning, running); peakBackground = Math.max(peakBackground, runningBackground);
  let released = false;
  const release = () => {if (released) return; released = true; running--; if (!job.user) runningBackground--; pump();};
  let result: Promise<unknown>;
  try {result = Promise.resolve(job.task(release));} catch (failure) {result = Promise.reject(failure);}
  result.then(release, release);
  return result;
}
function pump() {
  for (;;) {
    const at = queue.findIndex(job => free(job.user));
    if (at < 0) return;
    const [job] = queue.splice(at, 1);
    launch(job).then(job.settle![0], job.settle![1]);
  }
}
/**
 * Runs [task] when a slot is free (at once, and then the caller gets the task's own promise: no extra hop). `user` reads (a screen the
 * owner just opened, «Обновить») go before polls and event reloads and may use the one slot background reads cannot take. Calls that
 * must never wait (open a chat, send, run) do not use this at all.
 */
export function schedule<T>(task: (release: () => void) => Promise<T>, user = false): Promise<T> {
  if (free(user) && !queue.length) return launch({user, task}) as Promise<T>;
  return new Promise<T>((resolve, reject) => {
    const job: Job = {user, task, settle: [resolve as (value: unknown) => void, reject]};
    if (user) {const first = queue.findIndex(item => !item.user); queue.splice(first < 0 ? queue.length : first, 0, job);} else queue.push(job);
    pump();
  });
}
export const schedulerStats = () => ({running, runningBackground, queued: queue.length, started, peakRunning, peakBackground});

/* ───────────── entries ───────────── */
export type Snap<T> = {data: T | null; error: string; status: number; code: string; forbidden: RoleForbidden | null; loading: boolean; refreshing: boolean; stale: boolean};
export type Request = (path: string) => Promise<unknown>;
/** One consumer of an entry (one mounted `useResource`). The functions read the consumer's latest options. */
export type Sub = {active: () => boolean; poll: () => number | undefined; topics: readonly string[]; was?: boolean};
type Timer = ReturnType<typeof setTimeout>;
type Entry = {
  key: string; path: string; snap: Snap<unknown>; at: number; stamp: number; invalidAtStart: number; invalid: boolean; epoch: number;
  inflight: Promise<void> | null; followUp: Promise<void> | null; request: Request | null; lastFailure: unknown;
  subs: Set<Sub>; listeners: Set<() => void>; topics: Set<string>;
  poll: Timer | null; pollMs: number; invalTimer: Timer | null; touched: number; startedAt: number;
};
const entries = new Map<string, Entry>();
const topicIndex = new Map<string, Set<Entry>>();
const EMPTY_SNAP: Snap<never> = {data: null, error: '', status: 0, code: '', forbidden: null, loading: false, refreshing: false, stale: false};
export const emptySnap = EMPTY_SNAP as Snap<never>;
const initialSnap = (data: unknown): Snap<unknown> => ({...EMPTY_SNAP, data, loading: data === null});
const now = () => Date.now();
/** Only a backgrounded app pauses polls and reloads (iOS's short 'inactive' moments do not). */
export const appIsActive = () => AppState.currentState !== 'background';

export function entryOf(account: string, path: string): Entry {
  const key = account + '|' + path;
  let entry = entries.get(key);
  if (!entry) {
    entry = {key, path, snap: initialSnap(null), at: 0, stamp: 0, invalidAtStart: 0, invalid: false, epoch: 0, inflight: null, followUp: null, request: null, lastFailure: null, subs: new Set(), listeners: new Set(), topics: new Set(), poll: null, pollMs: 0, invalTimer: null, touched: 0, startedAt: 0};
    entries.set(key, entry);
    if (entries.size > MAX_ENTRIES) evict();
  }
  entry.touched = now();
  return entry;
}
function evict() {
  for (const [key, entry] of entries) {
    if (entries.size <= MAX_ENTRIES) return;
    if (entry.subs.size || entry.inflight || entry.listeners.size) continue;
    dispose(entry); entries.delete(key);
  }
}
/** Stops the entry's timers (nobody looks at it). It keeps its data and its topics: a later invalidate still marks it stale. */
function quiet(entry: Entry) {
  if (entry.poll) clearInterval(entry.poll);
  if (entry.invalTimer) clearTimeout(entry.invalTimer);
  entry.poll = null; entry.pollMs = 0; entry.invalTimer = null;
}
function dispose(entry: Entry) {
  quiet(entry);
  for (const name of entry.topics) topicIndex.get(name)?.delete(entry);
}
export const peekEntry = (account: string, path: string) => entries.get(account + '|' + path);
export const entryData = <T>(entry: Entry | undefined): T | undefined => entry && entry.snap.data !== null ? entry.snap.data as T : undefined;

function publish(entry: Entry, snap: Snap<unknown>) {entry.snap = snap; entry.listeners.forEach(listener => listener());}
export function subscribeEntry(entry: Entry, listener: () => void): () => void {entry.listeners.add(listener); return () => {entry.listeners.delete(listener);};}
export const snapOf = <T>(entry: Entry | null): Snap<T> => (entry ? entry.snap : EMPTY_SNAP) as Snap<T>;

const needsRefresh = (entry: Entry) => entry.invalid || entry.snap.data === null || now() - entry.at >= policyOf(entry.path).ttl;
const hasActive = (entry: Entry) => {for (const sub of entry.subs) if (sub.active()) return true; return false;};

/**
 * One read of [entry]. Never starts a second one while another runs: a plain call joins the running read; a `force` call (a write landed,
 * «Обновить») runs ONE more read right after it, shared by every caller that asks meanwhile (the running one may predate the write).
 */
export function refresh(entry: Entry, {force = false, user = false}: {force?: boolean; user?: boolean} = {}): Promise<void> {
  if (entry.inflight) {
    if (!force) return entry.inflight;
    return entry.followUp ??= entry.inflight.then(() => {entry.followUp = null; return begin(entry, user);});
  }
  return begin(entry, user);
}
function begin(entry: Entry, user: boolean): Promise<void> {
  if (entry.inflight) return entry.inflight;
  entry.startedAt = now();
  const promise = run(entry, user).finally(() => {if (entry.inflight === promise) entry.inflight = null;});
  entry.inflight = promise;
  return promise;
}
function run(entry: Entry, user: boolean): Promise<void> {
  const request = entry.request; if (!request) return Promise.resolve();
  const epoch = entry.epoch, stamp = entry.stamp, path = entry.path;
  const hadData = entry.snap.data !== null;
  const loading = !hadData, refreshing = hadData && user;
  if (entry.snap.loading !== loading || entry.snap.refreshing !== refreshing) publish(entry, {...entry.snap, loading, refreshing});
  return new Promise<void>(done => {
    let finished = false, timer: Timer | null = null;
    const finish = (apply: () => void) => {
      if (finished) return; finished = true; if (timer) clearTimeout(timer);
      if (epoch === entry.epoch) apply();
      done();
    };
    const succeed = (value: unknown) => finish(() => {
      if (hadData && entry.listeners.size) animateLayout();
      entry.at = now(); entry.lastFailure = null; if (entry.stamp === stamp) entry.invalid = false;
      publish(entry, {data: value, error: '', status: 0, code: '', forbidden: null, loading: false, refreshing: false, stale: false});
    });
    const fail = (failure: unknown) => finish(() => {
      entry.lastFailure = failure;
      const http = httpStatus(failure), refusal = roleForbidden(failure);
      if (refusal) noteForbidden(refusal);
      const base = {error: errorText(failure), status: http, code: errorCode(failure), forbidden: refusal, loading: false, refreshing: false};
      // Access was revoked or the object is gone: drop the copy so nothing stale stays visible.
      if (DENIED.includes(http)) {entry.at = 0; publish(entry, {...base, data: null, stale: false});}
      else publish(entry, {...base, data: entry.snap.data, stale: entry.snap.data !== null});
    });
    // The clock starts when the read actually leaves (not while it waits in the queue); a late answer is dropped and its slot is given back at the deadline.
    schedule(release => {timer = setTimeout(() => {release(); fail(new ApiError(REQUEST_TIMEOUT, path));}, RESOURCE_TIMEOUT_MS); return lightRead(request, path);}, user).then(succeed, fail);
  });
}

/** Joins a consumer. The first read starts when the consumer is on top and the data is missing, invalid or older than the TTL. */
export function attach(entry: Entry, sub: Sub, request: Request): () => void {
  entry.request = request; entry.subs.add(sub); sub.was = false;
  for (const name of sub.topics) {
    entry.topics.add(name);
    const set = topicIndex.get(name) ?? new Set<Entry>(); set.add(entry); topicIndex.set(name, set);
  }
  watchApp();
  sync(entry);
  return () => {
    entry.subs.delete(sub);
    sync(entry);
  };
}
/**
 * Re-reads what the consumers want now: starts or retunes the ONE poll (shortest interval among the consumers on top, never below the
 * policy's minimum) and, for a consumer that just became active, refreshes data that is missing, invalid or older than the TTL.
 */
export function sync(entry: Entry) {
  let trigger = false, wanted = 0, any = false;
  for (const sub of entry.subs) {
    const on = sub.active();
    if (on && !sub.was) trigger = true;
    sub.was = on;
    if (!on) continue;
    any = true;
    const poll = sub.poll();
    if (poll && poll > 0) wanted = wanted ? Math.min(wanted, poll) : poll;
  }
  const ms = wanted ? Math.max(wanted, policyOf(entry.path).minPoll) : 0;
  if (ms !== entry.pollMs) {
    if (entry.poll) clearInterval(entry.poll);
    entry.poll = null; entry.pollMs = 0;
    if (any && ms) {
      entry.pollMs = ms;
      entry.poll = setInterval(() => {
        if (!appIsActive() || !hasActive(entry)) return;
        // A reload a moment ago (an event, a mount) already did this poll's job.
        if (now() - entry.at < ms * 0.6 && !entry.invalid) return;
        void refresh(entry);
      }, ms);
      (entry.poll as {unref?: () => void}).unref?.();
    }
  }
  if (trigger && appIsActive() && needsRefresh(entry)) void refresh(entry, {user: entry.snap.data === null});
  if (!entry.subs.size) quiet(entry);
}

/** Marks every entry of [topic] stale; the ones somebody looks at reload once per INVALIDATE_MS, the others when they are next shown. */
export function invalidateTopics(names: readonly string[]) {
  for (const name of names) for (const entry of topicIndex.get(name) ?? []) markInvalid(entry);
}
export function markInvalid(entry: Entry) {
  entry.invalid = true; entry.stamp++;
  if (entry.invalTimer || !entry.subs.size) return;
  // One reload per burst: after INVALIDATE_MS, and for a heavy resource never sooner than its `gap` after the previous read started.
  const wait = Math.max(INVALIDATE_MS, policyOf(entry.path).gap - (now() - entry.startedAt));
  entry.invalTimer = setTimeout(() => {
    entry.invalTimer = null;
    if (appIsActive() && hasActive(entry)) void refresh(entry, {force: true});
  }, wait);
  (entry.invalTimer as {unref?: () => void}).unref?.();
}
/** «Обновить» or a write of this screen: a read now (after the one in flight, see `refresh`). */
export const reloadEntry = (entry: Entry | null): Promise<void> => entry ? refresh(entry, {force: true, user: true}) : Promise.resolve();
/** Optimistic edit of the shared data (every consumer sees it). */
export function editEntry<T>(entry: Entry | null, update: (previous: T | null) => T | null) {
  if (!entry) return;
  animateLayout();
  const next = update(entry.snap.data as T | null);
  publish(entry, {...entry.snap, data: next});
}
/** Seeds or replaces the stored answer (tests, and code that already holds a fresh one). */
export function storeResponse(account: string, path: string, value: unknown) {
  const entry = entryOf(account, path);
  entry.at = now(); publish(entry, {...entry.snap, data: value, loading: false});
}
export function dropResponse(account: string, path: string) {
  const entry = entries.get(account + '|' + path); if (!entry) return;
  entry.epoch++; entry.at = 0; publish(entry, initialSnap(null));
}
/** Sign-out or another identity: nothing of the old account may show. Entries nobody uses go, the others start empty. */
export function dropAll() {
  slimSupport = 'unknown';
  for (const [key, entry] of [...entries]) {
    entry.epoch++; entry.at = 0; entry.inflight = null; entry.followUp = null; entry.invalid = true; entry.lastFailure = null;
    for (const sub of entry.subs) sub.was = false;
    if (!entry.subs.size && !entry.listeners.size) {dispose(entry); entries.delete(key);}
    else publish(entry, initialSnap(null));
  }
}

/**
 * A read for code that is not a hook (polls in a list, a lookup): it shares the entry, the single flight, the TTL and the queue of
 * the hooks. Resolves with the data (young enough: no request at all) or rejects with the failure of the read.
 */
export async function readShared<T>(account: string, path: string, request: Request, maxAgeMs = policyOf(path).ttl): Promise<T> {
  const entry = entryOf(account, path);
  entry.request = request;
  if (entry.snap.data !== null && !entry.invalid && now() - entry.at < maxAgeMs) return entry.snap.data as T;
  await refresh(entry);
  if (entry.lastFailure) throw entry.lastFailure;
  const data = entry.snap.data;
  if (data === null) throw new Error('RPC_ERROR');
  return data as T;
}

/* ───────────── the app going to the background and back ───────────── */
let watching: {remove: () => void} | null = null;
function watchApp() {
  if (watching) return;
  watching = AppState.addEventListener('change', state => {
    if (state !== 'active') return;
    for (const entry of entries.values()) if (entry.subs.size && hasActive(entry) && (entry.invalid || now() - entry.at >= FOREGROUND_STALE_MS)) void refresh(entry);
  });
}

/** Test seam: forget everything (entries, timers, queue counters). */
export function resetResourceStore() {
  for (const entry of entries.values()) {dispose(entry); entry.epoch++;}
  watching?.remove?.(); watching = null; slimSupport = 'unknown';
  entries.clear(); topicIndex.clear(); queue.length = 0; running = 0; runningBackground = 0; started = 0; peakRunning = 0; peakBackground = 0;
}
