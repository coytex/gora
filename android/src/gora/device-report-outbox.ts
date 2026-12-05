import {bridge, call, errorCode, OFFLINE} from '../native';
import {currentAccount} from './account-now';

/**
 * B-06 / D-22: the outcome of a device action is not lost when the link drops before `deviceActions.report` goes through. The agent waits for
 * that report; the physical action has already happened. The report is kept (on this phone, in the vault the drafts use), retried with a
 * growing pause until the server takes it, never more than once per action (key = account + run + tool call), and dropped when the
 * account changes. The action itself is never run again by a retry.
 */
export type ReportPayload = {runId: string; toolCallId: string; action: string; ok: boolean; detail: string; result?: unknown};
type Entry = {key: string; account: string; payload: ReportPayload; at: number; attempts: number; nextAt: number};
export type OutboxDeps = {
  read: () => Promise<string | null>; write: (body: string) => Promise<void>; erase: () => Promise<void>;
  send: (payload: ReportPayload) => Promise<void>;
  /** accountKey of the connected session, '' when there is none. */
  account: () => string; connected: () => boolean; now: () => number;
  schedule: (run: () => void, ms: number) => () => void;
};
export const BACKOFF_MS = [1000, 2000, 5000, 15000, 30000, 60000];
/** The agent's run does not wait for ever; an older report is useless. */
export const MAX_AGE_MS = 30 * 60000;
export const MAX_ATTEMPTS = 30;
const isTransient = (code: string) => [...(OFFLINE ?? []), 'LOCKED', 'RATE_LIMITED', 'SESSION_BUSY', 'BUSY', 'IDENTITY_UNVERIFIED'].includes(code);
export const reportKey = (account: string, payload: Pick<ReportPayload, 'runId' | 'toolCallId'>) => `${account}|${payload.runId}|${payload.toolCallId}`;

export function createReportOutbox(deps: OutboxDeps) {
  let entries: Entry[] | null = null, flushing: Promise<void> | null = null, again = false, cancel: (() => void) | null = null;
  const load = async () => {
    if (entries) return;
    try {const parsed = JSON.parse((await deps.read()) ?? '[]'); entries = Array.isArray(parsed) ? parsed.filter(item => item && typeof item.key === 'string' && item.payload) : [];} catch {entries = [];}
  };
  const save = async () => {try {if (entries!.length) await deps.write(JSON.stringify(entries)); else await deps.erase();} catch {/* locked: it stays in memory */}};
  const arm = () => {
    cancel?.(); cancel = null;
    if (!entries?.length) return;
    const next = Math.min(...entries.map(item => item.nextAt));
    cancel = deps.schedule(() => void flush(), Math.max(1000, next - deps.now()));
  };
  async function run() {
    await load();
    const account = deps.account(), now = deps.now();
    // Another account's reports (server switched, device revoked) and stale ones are dropped, not sent anywhere.
    const before = entries!.length;
    entries = entries!.filter(item => now - item.at <= MAX_AGE_MS && (!account || item.account === account));
    let changed = entries.length !== before;
    if (account && deps.connected()) {
      for (const item of [...entries]) {
        if (item.nextAt > now) continue;
        try {await deps.send(item.payload); entries = entries.filter(other => other !== item); changed = true;}
        catch (failure) {
          const code = errorCode(failure);
          if (isTransient(code) && item.attempts + 1 < MAX_ATTEMPTS) {item.attempts += 1; item.nextAt = now + BACKOFF_MS[Math.min(item.attempts - 1, BACKOFF_MS.length - 1)]; changed = true;}
          else {entries = entries.filter(other => other !== item); changed = true;}   // the server refused it: retrying cannot help
        }
      }
    }
    if (changed) await save();
    arm();
  }
  async function flush(): Promise<void> {
    if (flushing) {again = true; return flushing;}
    flushing = (async () => {do {again = false; await run();} while (again);})().finally(() => {flushing = null;});
    return flushing;
  }
  return {
    /** Keeps the report (replacing one of the same action) and tries to send it right away. */
    async add(payload: ReportPayload): Promise<void> {
      await load();
      const account = deps.account();
      if (!account) return;
      const key = reportKey(account, payload);
      entries = entries!.filter(item => item.key !== key);
      entries.push({key, account, payload, at: deps.now(), attempts: 0, nextAt: 0});
      await save();
      await flush();
    },
    flush,
    /** For tests and the account switch: what is waiting. */
    pending: async () => {await load(); return entries!.map(item => ({...item}));},
  };
}

/** session.ts is read lazily: it binds native hooks when imported, which a chat or a test must not trigger just by loading this file. */
const session = (): typeof import('./session') | null => {try {return require('./session');} catch {return null;}};
const connectedNow = () => {try {return session()?.sessionNow().phase === 'connected';} catch {return false;}};
const IO_KEY = 'ui:device-report-outbox';
export const deviceReports = createReportOutbox({
  read: async () => (await bridge.readFormDraft(IO_KEY))?.body ?? null,
  write: async body => {await bridge.writeFormDraft(IO_KEY, {title: '', body, fields: {}, intent: null});},
  erase: async () => {await bridge.eraseFormDraft(IO_KEY);},
  send: async payload => {await call('deviceActions.report', payload, true);},
  account: currentAccount,
  connected: connectedNow,
  now: () => Date.now(),
  schedule: (fn, ms) => {const timer = setTimeout(fn, ms); return () => clearTimeout(timer);},
});
