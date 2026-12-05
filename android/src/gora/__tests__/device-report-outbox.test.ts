const mockStore = new Map<string, string>();
jest.mock('../../native', () => ({
  bridge: {readFormDraft: jest.fn(async (key: string) => mockStore.has(key) ? {body: mockStore.get(key)} : null), writeFormDraft: jest.fn(), eraseFormDraft: jest.fn()},
  call: jest.fn(), errorCode: (failure: unknown) => String((failure as {code?: string})?.code ?? 'X'), OFFLINE: ['NETWORK_UNCERTAIN', 'STREAM_CLOSED', 'TUNNEL_CLOSED', 'CONNECTION_KEY_OR_STORAGE_FAILED'],
}));
jest.mock('../account-now', () => ({currentAccount: () => 'a'}));
import {BACKOFF_MS, MAX_AGE_MS, createReportOutbox, type OutboxDeps, type ReportPayload} from '../device-report-outbox';

const payload = (toolCallId = 't1', runId = 'run-1'): ReportPayload => ({runId, toolCallId, action: 'alarms.set', ok: true, detail: 'ok'});
const offline = Object.assign(new Error('x'), {code: 'NETWORK_UNCERTAIN'});

function harness(overrides: Partial<OutboxDeps> = {}) {
  const store = {body: null as string | null};
  const clock = {now: 1_000_000};
  const timers: {run: () => void; ms: number}[] = [];
  const sent: ReportPayload[] = [];
  const state = {account: 'srv-a/prof/dev', connected: true, fail: null as unknown};
  const deps: OutboxDeps = {
    read: async () => store.body, write: async body => {store.body = body;}, erase: async () => {store.body = null;},
    send: async item => {if (state.fail) throw state.fail; sent.push(item);},
    account: () => state.account, connected: () => state.connected, now: () => clock.now,
    schedule: (run, ms) => {const timer = {run, ms}; timers.push(timer); return () => {const at = timers.indexOf(timer); if (at >= 0) timers.splice(at, 1);};},
    ...overrides,
  };
  return {deps, store, clock, timers, sent, state, make: () => createReportOutbox(deps)};
}

describe('device action reports are kept until the server takes them (B-06, D-22)', () => {
  it('sends at once and keeps nothing when the server answers', async () => {
    const h = harness(); const outbox = h.make();
    await outbox.add(payload());
    expect(h.sent).toEqual([payload()]);
    expect(h.store.body).toBeNull();
    expect(await outbox.pending()).toEqual([]);
  });
  it('after a connection drop the report is stored and retried with a growing pause', async () => {
    const h = harness(); const outbox = h.make();
    h.state.fail = offline;
    await outbox.add(payload());
    expect(h.sent).toEqual([]);
    expect(JSON.parse(h.store.body!)).toHaveLength(1);
    expect(h.timers).toHaveLength(1);
    // too early: nothing is sent, the entry waits
    h.clock.now += 500; await outbox.flush();
    expect(h.sent).toEqual([]);
    h.clock.now += BACKOFF_MS[0]; await outbox.flush();
    expect((await outbox.pending())[0].attempts).toBe(2);
    h.state.fail = null; h.clock.now += BACKOFF_MS[1] + 1; await outbox.flush();
    expect(h.sent).toEqual([payload()]);
    expect(h.store.body).toBeNull();
  });
  it('survives a restart of the app: a new outbox over the same storage sends it', async () => {
    const h = harness(); h.state.fail = offline;
    await h.make().add(payload('t9'));
    h.state.fail = null; h.clock.now += 10_000;
    const restarted = h.make();
    await restarted.flush();
    expect(h.sent.map(item => item.toolCallId)).toEqual(['t9']);
  });
  it('is idempotent per action: the same run and tool call is kept and sent once', async () => {
    const h = harness(); const outbox = h.make(); h.state.fail = offline;
    await outbox.add(payload('t1')); await outbox.add({...payload('t1'), detail: 'again'}); await outbox.add(payload('t2'));
    expect((await outbox.pending()).map(item => item.payload.toolCallId).sort()).toEqual(['t1', 't2']);
    h.state.fail = null; h.clock.now += 2 * 60_000; await outbox.flush();
    expect(h.sent.filter(item => item.toolCallId === 't1')).toHaveLength(1);
    expect(h.sent.find(item => item.toolCallId === 't1')!.detail).toBe('again');
  });
  it('waits while the phone is not connected', async () => {
    const h = harness(); const outbox = h.make(); h.state.connected = false;
    await outbox.add(payload());
    expect(h.sent).toEqual([]); expect(await outbox.pending()).toHaveLength(1);
    h.state.connected = true; await outbox.flush();
    expect(h.sent).toHaveLength(1);
  });
  it('is cleared when another account connects, and never sent there', async () => {
    const h = harness(); const outbox = h.make(); h.state.fail = offline;
    await outbox.add(payload());
    h.state.fail = null; h.state.account = 'srv-b/prof/dev'; h.clock.now += 10_000;
    await outbox.flush();
    expect(h.sent).toEqual([]); expect(await outbox.pending()).toEqual([]); expect(h.store.body).toBeNull();
  });
  it('drops a report the server refuses and one that is too old', async () => {
    const h = harness(); const outbox = h.make();
    h.state.fail = Object.assign(new Error('x'), {code: 'NOT_FOUND'});
    await outbox.add(payload('t1'));
    expect(await outbox.pending()).toEqual([]);
    h.state.fail = offline; await outbox.add(payload('t2'));
    h.state.fail = null; h.clock.now += MAX_AGE_MS + 1; await outbox.flush();
    expect(h.sent).toEqual([]); expect(await outbox.pending()).toEqual([]);
  });
  it('does not keep anything without an account', async () => {
    const h = harness(); const outbox = h.make(); h.state.account = '';
    await outbox.add(payload());
    expect(h.store.body).toBeNull(); expect(h.sent).toEqual([]);
  });
});
