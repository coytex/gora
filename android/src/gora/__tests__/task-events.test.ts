import {POLL_FALLBACK, POLL_SAFETY, startTaskEvents, taskPoll} from '../task-events';

type Handler = (event: any) => void; // eslint-disable-line @typescript-eslint/no-explicit-any
function fakeBridge(options: {failSubscribe?: boolean} = {}) {
  const handlers: Record<string, Handler[]> = {};
  const bridge = {
    subscribe: jest.fn(async () => {if (options.failSubscribe) throw new Error('down'); return 'sub1';}),
    unsubscribe: jest.fn(async () => {}),
    on: jest.fn((name: string, fn: Handler) => {(handlers[name] ||= []).push(fn); return () => {handlers[name] = (handlers[name] || []).filter(item => item !== fn);};}),
  };
  const emit = (name: string, event: unknown) => (handlers[name] || []).slice().forEach(fn => fn(event));
  return {bridge, emit};
}
const flush = async () => {for (let i = 0; i < 5; i++) await Promise.resolve();};

describe('task events (beta.40: topic events instead of a 5 s poll)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  it('polls fast only while the stream is down', () => {
    expect(taskPoll(false)).toBe(POLL_FALLBACK);
    expect(taskPoll(true)).toBe(POLL_SAFETY);
    expect(POLL_SAFETY).toBeGreaterThan(POLL_FALLBACK);
  });
  it('goes live, reloads once on connect and once per burst of events', async () => {
    const {bridge, emit} = fakeBridge(), live: boolean[] = [], onChange = jest.fn();
    const stop = startTaskEvents(bridge, value => live.push(value), {onChange, throttleMs: 400});
    await flush();
    expect(bridge.subscribe).toHaveBeenCalledWith('projectOrchestrator.onEvent', '{}');
    expect(live).toEqual([true]);
    expect(onChange).toHaveBeenCalledTimes(1);
    emit('subscriptionEvent', {id: 'sub1', data: {type: 'tasks-changed'}});
    emit('subscriptionEvent', {id: 'sub1', data: {type: 'tasks-changed'}});
    emit('subscriptionEvent', {id: 'other', data: {}});
    jest.advanceTimersByTime(399); expect(onChange).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(2); expect(onChange).toHaveBeenCalledTimes(2);
    stop();
    expect(bridge.unsubscribe).toHaveBeenCalledWith('sub1');
    expect(live[live.length - 1]).toBe(false);
  });
  it('falls back to polling when the stream closes and reconnects later', async () => {
    const {bridge, emit} = fakeBridge(), live: boolean[] = [];
    const stop = startTaskEvents(bridge, value => live.push(value), {onChange: () => {}, retryMs: 1000});
    await flush();
    emit('subscriptionClosed', {id: 'sub1', code: 'NETWORK'});
    expect(live).toEqual([true, false]);
    jest.advanceTimersByTime(1000); await flush();
    expect(bridge.subscribe).toHaveBeenCalledTimes(2);
    expect(live).toEqual([true, false, true]);
    stop();
  });
  it('never goes live when subscribing fails, and keeps retrying', async () => {
    const {bridge} = fakeBridge({failSubscribe: true}), live: boolean[] = [];
    const stop = startTaskEvents(bridge, value => live.push(value), {onChange: () => {}, retryMs: 500});
    await flush();
    expect(live).toEqual([false]);
    jest.advanceTimersByTime(500); await flush();
    expect(bridge.subscribe).toHaveBeenCalledTimes(2);
    stop();
    jest.advanceTimersByTime(5000); await flush();
    expect(bridge.subscribe).toHaveBeenCalledTimes(2);
  });
});
