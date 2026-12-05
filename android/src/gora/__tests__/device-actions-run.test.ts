jest.mock('../../native', () => ({call: jest.fn(), bridge: {}, errorCode: () => 'X', OFFLINE: []}));
jest.mock('../../api', () => ({invalidate: jest.fn()}));
jest.mock('../device', () => ({device: {action: jest.fn()}}));
jest.mock('../life', () => ({resyncNotifications: jest.fn()}));
jest.mock('../account-now', () => ({currentAccount: () => 'a'}));
jest.mock('../device-report-outbox', () => ({deviceReports: {add: jest.fn(), flush: jest.fn()}}));
import {CLAIM_WINDOW_MS, claimRun, detailBelongs} from '../device-actions';
import type {MessageDetail} from '../contracts';

describe('a device action runs only for the run this phone started (A-04, B-13)', () => {
  const now = 10_000_000;
  it('a send with a known run id authorizes exactly that run, for as long as it lasts', () => {
    const sent = {at: now - 3 * 3600_000, runId: 'run-mine'};
    expect(claimRun(sent, 'run-mine', now).mine).toBe(true);          // no 30-minute cut-off for a live run
    expect(claimRun(sent, 'run-desktop', now).mine).toBe(false);      // another run in the same sub-chat
  });
  it('no run on screen means nothing runs', () => {
    expect(claimRun({at: now, runId: 'r'}, null, now).mine).toBe(false);
    expect(claimRun(undefined, 'r', now).mine).toBe(false);
  });
  it('a send without a known run id claims the first run that appears soon after, and only that one', () => {
    const first = claimRun({at: now - 1000, runId: null}, 'run-1', now);
    expect(first.mine).toBe(true); expect(first.sent!.runId).toBe('run-1');
    expect(claimRun(first.sent, 'run-2', now + 1000).mine).toBe(false);
    expect(claimRun(first.sent, 'run-1', now + 1000).mine).toBe(true);
  });
  it('an unclaimed send expires', () => {
    expect(claimRun({at: now - CLAIM_WINDOW_MS - 1, runId: null}, 'run-late', now).mine).toBe(false);
  });
  it('a detail that names another run is refused, one without a run name follows the current run', () => {
    const detail = (extra: object) => ({id: 'd', kind: 'tool', label: 'device_action', text: '', state: 'input-available', ...extra}) as MessageDetail;
    expect(detailBelongs(detail({}), 'run-1')).toBe(true);
    expect(detailBelongs(detail({runId: 'run-1'}), 'run-1')).toBe(true);
    expect(detailBelongs(detail({runId: 'run-2'}), 'run-1')).toBe(false);
  });
});
