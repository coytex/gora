import {NativeGoraBridge} from '../GoraNative';
import {BRIDGE_DEADLINES_MS, REQUEST_TIMEOUT, withDeadline} from '../deadline';
import {ApiError} from '../contracts';
import type {RawGoraNative} from '../types';

beforeEach(() => {jest.useFakeTimers();});
afterEach(() => {jest.useRealTimers();});

describe('withDeadline', () => {
  it('passes a result and a failure through before the clock runs out', async () => {
    await expect(withDeadline(Promise.resolve(7), 1000)).resolves.toBe(7);
    await expect(withDeadline(Promise.reject(new Error('x')), 1000)).rejects.toThrow('x');
  });
  it('rejects with REQUEST_TIMEOUT when the call never answers, and drops a late answer', async () => {
    let late!: (value: number) => void;
    const racing = withDeadline(new Promise<number>(resolve => {late = resolve;}), 5000, 'openChat');
    const outcome = racing.then(() => 'answered', (failure: ApiError) => `${failure.code}:${failure.operation}`);
    jest.advanceTimersByTime(5000);
    expect(await outcome).toBe('REQUEST_TIMEOUT:openChat');
    late(1);                                   // the late answer is dropped quietly
    await Promise.resolve();
  });
});

describe('the bridge never leaves a screen waiting for a native call that hangs', () => {
  const hung = () => new Promise<never>(() => {});
  const bridge = () => new NativeGoraBridge({rpc: hung, openChat: hung, openHub: hung, send: hung, reconnect: hung, getChat: hung, olderMessages: hung, getSession: () => Promise.resolve('{"phase":"locked"}')} as unknown as RawGoraNative,
    {addListener: () => ({remove: () => {}})} as never);
  it('bounds the calls of the open sequence, a send, a feature call and the paging', async () => {
    const b = bridge();
    const results = [b.openChat('c', 's'), b.openHub(), b.send(), b.reconnect(), b.getChat(), b.rpc('chats.get', '{}', false), b.olderMessages('s', 10, 40)].map(call => call.then(() => 'ok', (failure: ApiError) => failure.code));
    jest.advanceTimersByTime(Math.max(...Object.values(BRIDGE_DEADLINES_MS)) + 1);
    expect(await Promise.all(results)).toEqual(Array(7).fill(REQUEST_TIMEOUT));
  });
  it('keeps the operation name of a feature call (the path) on its error', async () => {
    const b = bridge();
    const result = b.rpc('chats.get', '{}', false).catch((failure: ApiError) => failure);
    jest.advanceTimersByTime(BRIDGE_DEADLINES_MS.rpc + 1);
    expect(await result).toMatchObject({code: REQUEST_TIMEOUT, operation: 'chats.get'});
  });
  it('does not bound a call that waits for a person (a session read still answers)', async () => {
    const b = bridge();
    await expect(b.getSession()).resolves.toMatchObject({phase: 'locked'});
  });
});
