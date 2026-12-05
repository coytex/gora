/** 2026-12-02 (wave 2): one open per tap, a replaced open is silent, a deleted sub-chat is recovered or named, an open never spins for ever. */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {AppState} from 'react-native';
import type {ChatView} from '../contracts';

const mockHandlers: Record<string, (payload: unknown) => void> = {};
const mockCall = jest.fn(), mockOpenChat = jest.fn(), mockGetChat = jest.fn(), mockRevive = jest.fn();
jest.mock('../../native', () => ({
  bridge: {getChat: () => mockGetChat(), openChat: (...args: unknown[]) => mockOpenChat(...args), openHub: jest.fn(), refreshHistory: jest.fn(), reconnect: jest.fn(), on: jest.fn((event: string, listener: (payload: unknown) => void) => {mockHandlers[event] = listener; return () => {};})},
  call: (...args: unknown[]) => mockCall(...args), errorCode: (e: {code?: string}) => e?.code ?? 'X', serverMessage: () => null, withTunnel: (fn: () => unknown) => fn(), unlockPending: () => false, reviveTunnel: () => mockRevive(),
}));
jest.mock('../../nav', () => ({useScreenActive: () => mockActive}));
jest.mock('../device-actions', () => ({markSent: jest.fn(), useDeviceActions: () => ({chips: [], confirm: null})}));
jest.mock('../chat-offline', () => ({useChatResilience: () => {}}));

import {useNativeChat, SLOW_OPEN_MS, OPEN_HARD_MS, REVIVE_WAIT_MS, type ChatTarget} from '../chat';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
let mockActive = true;
const viewOf = (subChatId: string) => ({chatId: 'c1', subChatId, role: 'chat', phase: 'ready', pending: false, runId: null, history: [], subChats: [{id: subChatId, name: 'x'}], historyRevision: 1, draft: null, streamText: '', details: []} as unknown as ChatView);
const flush = () => act(async () => {for (let i = 0; i < 6; i++) await Promise.resolve();});
const advance = async (ms: number) => {await act(async () => {jest.advanceTimersByTime(ms);}); await flush();};

let hook: ReturnType<typeof useNativeChat>;
let appStateListener: ((state: string) => void) | null = null;
function Probe({target}: {target: ChatTarget}) {hook = useNativeChat(target, {watchRuns: false}); return null;}
let tree: renderer.ReactTestRenderer | null = null;
const mount = async (target: ChatTarget = {kind: 'chat', chatId: 'c1', subChatId: 's1'}) => {await act(async () => {tree = renderer.create(<Probe target={target}/>);}); await flush();};
const deferred = () => {let resolve!: (view: ChatView) => void, reject!: (failure: unknown) => void; const promise = new Promise<ChatView>((a, b) => {resolve = a; reject = b;}); return {promise, resolve, reject};};

beforeEach(() => {
  jest.useFakeTimers(); mockActive = true; appStateListener = null;
  for (const key of Object.keys(mockHandlers)) delete mockHandlers[key];
  mockCall.mockReset(); mockOpenChat.mockReset(); mockGetChat.mockReset(); mockRevive.mockReset(); mockRevive.mockResolvedValue(true);
  mockGetChat.mockResolvedValue(null);
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, listener: (state: string) => void) => {appStateListener = listener; return {remove: () => {}};}) as never);
});
afterEach(() => {act(() => {tree?.unmount();}); tree = null; jest.useRealTimers(); jest.restoreAllMocks();});

it('one tap opens the chat once: the effect that runs again (the app comes back, the screen is shown again) joins the open that is still going', async () => {
  const open = deferred();
  mockOpenChat.mockReturnValue(open.promise);
  await mount();
  expect(mockOpenChat).toHaveBeenCalledTimes(1);
  await act(async () => {appStateListener?.('active');}); await flush();
  await act(async () => {appStateListener?.('active');}); await flush();
  expect(mockOpenChat).toHaveBeenCalledTimes(1);
  await act(async () => {open.resolve(viewOf('s1'));}); await flush();
  expect(hook.view?.subChatId).toBe('s1');
  expect(hook.opening).toBe(false);
  expect(hook.error).toBeNull();
});

it('a deleted sub-chat is opened at the task\'s current one (the task is read again once)', async () => {
  mockOpenChat.mockImplementation(async (_chat: string, sub: string) => {if (sub === 's1') throw {code: 'SUBCHAT_NOT_FOUND'}; return viewOf(sub);});
  mockCall.mockResolvedValue({id: 't1', taskSubChatId: 's2'});
  await mount();
  expect(mockCall).toHaveBeenCalledWith('projectOrchestrator.taskForChat', {chatId: 'c1'});
  expect(mockOpenChat.mock.calls.map(call => call[1])).toEqual(['s1', 's2']);
  expect(hook.view?.subChatId).toBe('s2');
  expect(hook.error).toBeNull();
  expect(mockCall.mock.calls.filter(([path]) => path === 'projectOrchestrator.taskForChat')).toHaveLength(1);
});

it('a deleted sub-chat with nowhere to go says so (no cached transcript, no silent close): the error stays for the «Беседа удалена» state', async () => {
  mockOpenChat.mockRejectedValue({code: 'SUBCHAT_NOT_FOUND'});
  mockCall.mockResolvedValue({id: 't1', taskSubChatId: 's1'});
  await mount();
  expect(hook.error).toBe('SUBCHAT_NOT_FOUND');
  expect(hook.view).toBeNull();
  expect(hook.opening).toBe(false);
  expect(mockOpenChat).toHaveBeenCalledTimes(1);
});

it('a redirect that fails the same way does not loop', async () => {
  mockOpenChat.mockRejectedValue({code: 'SUBCHAT_NOT_FOUND'});
  mockCall.mockResolvedValue({id: 't1', taskSubChatId: 's2'});
  await mount();
  expect(mockOpenChat.mock.calls.map(call => call[1])).toEqual(['s1', 's2']);
  expect(hook.error).toBe('SUBCHAT_NOT_FOUND');
  expect(hook.opening).toBe(false);
});

it('an open that another conversation replaced shows no error, and is tried once more a moment later', async () => {
  mockOpenChat.mockRejectedValueOnce({code: 'OPEN_SUPERSEDED'}).mockResolvedValue(viewOf('s1'));
  await mount();
  expect(hook.error).toBeNull();
  expect(hook.opening).toBe(true);          // still opening, not failed
  await advance(1600);
  expect(mockOpenChat).toHaveBeenCalledTimes(2);
  expect(hook.view?.subChatId).toBe('s1');
  expect(hook.opening).toBe(false);
});

it('an open that never answers says «still opening» after 8 s and ends with an error and «Повторить» at the hard deadline; a late success replaces it', async () => {
  const open = deferred();
  mockOpenChat.mockReturnValue(open.promise);
  await mount();
  expect(hook.slow).toBe(false);
  await advance(SLOW_OPEN_MS + 100);
  expect(hook.slow).toBe(true);
  expect(hook.opening).toBe(true);
  await advance(OPEN_HARD_MS);
  expect(hook.opening).toBe(false);
  expect(hook.error).toBe('REQUEST_TIMEOUT');
  await act(async () => {open.resolve(viewOf('s1'));}); await flush();
  expect(hook.view?.subChatId).toBe('s1');
  expect(hook.error).toBeNull();
});

it('«Повторить» during a slow open makes its own native call (the native owner joins the one already opening); a late answer settles the screen', async () => {
  const open = deferred();
  mockOpenChat.mockReturnValue(open.promise);
  await mount();
  await act(async () => {void hook.retry();}); await flush();
  expect(mockOpenChat).toHaveBeenCalledTimes(2);
  await act(async () => {open.resolve(viewOf('s1'));}); await flush();
  expect(hook.view?.subChatId).toBe('s1');
});

it('the hard deadline waits for a person answering the unlock prompt, but not for ever', async () => {
  const native = jest.requireMock('../../native') as {unlockPending: () => boolean};
  const open = deferred();
  mockOpenChat.mockReturnValue(open.promise);
  let unlocking = true;
  native.unlockPending = () => unlocking;
  await mount();
  await advance(OPEN_HARD_MS + 100);
  expect(hook.opening).toBe(true);           // the unlock is being answered: no error over it
  await advance(15000 * 3);
  expect(hook.opening).toBe(true);
  await advance(15000 * 8);                  // a revival that never ends is not waited for beyond the cap
  expect(hook.opening).toBe(false);
  expect(hook.error).toBe('REQUEST_TIMEOUT');
  unlocking = false;
});

// Its own chat id: the shared open of a target (openRuns) must not be one an earlier test left hanging.
const own: ChatTarget = {kind: 'chat', chatId: 'c9', subChatId: 's9'};
const linked = {...viewOf('s9'), chatId: 'c9'} as ChatView;
describe('«Повторить» after a lost link (D2)', () => {
  for (const code of ['NOT_ENROLLED', 'NETWORK_UNCERTAIN', 'TUNNEL_CLOSED']) {
    it(`the first open fails with ${code}: the retry restores the session first, then opens`, async () => {
      const order: string[] = [];
      mockRevive.mockImplementation(async () => {order.push('revive'); return true;});
      mockOpenChat.mockImplementationOnce(async () => {order.push('open'); throw {code};}).mockImplementation(async () => {order.push('open'); return linked;});
      await mount(own);
      expect(hook.error).toBe(code);
      expect(mockRevive).not.toHaveBeenCalled();
      await act(async () => {void hook.retry();}); await flush();
      expect(order).toEqual(['open', 'revive', 'open']);
      expect(hook.error).toBeNull();
      expect(hook.view?.subChatId).toBe('s9');
      expect(hook.opening).toBe(false);
    });
  }
  it('a retry after an error that is not about the link does not restore anything', async () => {
    mockOpenChat.mockRejectedValueOnce({code: 'FORBIDDEN'}).mockResolvedValue(linked);
    await mount(own);
    expect(hook.error).toBe('FORBIDDEN');
    await act(async () => {void hook.retry();}); await flush();
    expect(mockRevive).not.toHaveBeenCalled();
    expect(hook.view?.subChatId).toBe('s9');
  });
  it('a restore that does not bring the link back leaves the open to report its own failure (never a stuck spinner)', async () => {
    mockRevive.mockResolvedValue(false);
    mockOpenChat.mockRejectedValue({code: 'NOT_ENROLLED'});
    await mount(own);
    await act(async () => {void hook.retry();}); await flush();
    expect(mockRevive).toHaveBeenCalledTimes(1);
    expect(hook.error).toBe('NOT_ENROLLED');
    expect(hook.opening).toBe(false);
  });
});

const sessionBack = async () => {
  await act(async () => {mockHandlers.sessionChanged?.({phase: 'connecting', problem: null, restoring: true});});
  await act(async () => {mockHandlers.sessionChanged?.({phase: 'connected', problem: null, restoring: false});}); await flush();
};
describe('the screen-level watchdog of an open (D8)', () => {
  const stuckTarget: ChatTarget = {kind: 'chat', chatId: 'c8', subChatId: 's8'};
  const stuck = {...viewOf('s8'), chatId: 'c8', canSend: false, unavailableReason: 'LOCKED', problem: null} as unknown as ChatView;
  const usable = {...stuck, canSend: true, unavailableReason: null} as unknown as ChatView;
  it('an open that ended with a view nobody can use says «дольше обычного» with «Повторить» after the slow time, and the error after the hard time', async () => {
    mockOpenChat.mockResolvedValue(stuck);
    await mount(stuckTarget);
    expect(hook.opening).toBe(false); expect(hook.unsettled).toBe(true); expect(hook.slow).toBe(false); expect(hook.stalled).toBe(false);
    await advance(SLOW_OPEN_MS + 100);
    expect(hook.slow).toBe(true); expect(hook.stalled).toBe(false);
    await advance(OPEN_HARD_MS);
    expect(hook.stalled).toBe(true);
  });
  it('«Повторить» on it opens again for real (a new native call, not the promise that already ended) and a usable view ends the wait', async () => {
    mockOpenChat.mockResolvedValueOnce(stuck).mockResolvedValue(usable);
    await mount(stuckTarget);
    await advance(OPEN_HARD_MS + SLOW_OPEN_MS);
    expect(hook.stalled).toBe(true);
    await act(async () => {void hook.retry();}); await flush();
    expect(mockOpenChat).toHaveBeenCalledTimes(2);
    expect(hook.view?.canSend).toBe(true);
    expect(hook.unsettled).toBe(false); expect(hook.stalled).toBe(false); expect(hook.slow).toBe(false);
  });
  it('the session coming back re-opens a screen that is not usable, by itself', async () => {
    mockOpenChat.mockResolvedValueOnce(stuck).mockResolvedValue(usable);
    await mount(stuckTarget);
    expect(mockOpenChat).toHaveBeenCalledTimes(1);
    await sessionBack();
    expect(mockOpenChat).toHaveBeenCalledTimes(2);
    expect(hook.view?.canSend).toBe(true);
  });
  it('a healthy session that only flips busy/idle does not re-open a chat that is still loading its catalog (the double open of D4 stays gone)', async () => {
    mockOpenChat.mockResolvedValue(stuck);
    await mount(stuckTarget);
    await act(async () => {mockHandlers.sessionChanged?.({phase: 'connected', problem: null, busy: true});});
    await act(async () => {mockHandlers.sessionChanged?.({phase: 'connected', problem: null, busy: false});}); await flush();
    expect(mockOpenChat).toHaveBeenCalledTimes(1);
  });
  it('the session coming back leaves a usable screen alone, and one that is not on top', async () => {
    mockOpenChat.mockResolvedValue(usable);
    await mount(stuckTarget);
    await sessionBack();
    expect(mockOpenChat).toHaveBeenCalledTimes(1);
  });
  it('an open that failed on the link opens again when the session is back; one that failed for another reason does not', async () => {
    mockOpenChat.mockRejectedValueOnce({code: 'NETWORK_UNCERTAIN'}).mockResolvedValue(usable);
    await mount(stuckTarget);
    expect(hook.error).toBe('NETWORK_UNCERTAIN');
    await sessionBack();
    expect(mockOpenChat).toHaveBeenCalledTimes(2);
    expect(hook.view?.canSend).toBe(true);
    expect(hook.error).toBeNull();
  });
  it('«Повторить» after a link failure re-runs the open even when the restore never ends (it waits for the restore only a few seconds)', async () => {
    mockOpenChat.mockRejectedValueOnce({code: 'TUNNEL_CLOSED'}).mockResolvedValue(usable);
    await mount({kind: 'chat', chatId: 'c8', subChatId: 's8b'});
    expect(hook.error).toBe('TUNNEL_CLOSED');
    mockRevive.mockImplementation(() => new Promise(() => {}));   // a restore that hangs
    await act(async () => {void hook.retry();}); await flush();
    expect(mockOpenChat).toHaveBeenCalledTimes(1);               // still waiting for the restore
    await advance(REVIVE_WAIT_MS + 100);
    expect(mockOpenChat).toHaveBeenCalledTimes(2);
    expect(hook.error).toBeNull();
  });
});
