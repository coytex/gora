import {openNative} from '../chat';
import type {ChatView} from '../contracts';
import {currentTaskSubChat} from '../chat';
import {call} from '../../native';

jest.mock('../../native', () => ({bridge: {getChat: jest.fn(), openChat: jest.fn(), openHub: jest.fn(), on: jest.fn()}, call: jest.fn(), errorCode: (e: {code?: string}) => e?.code ?? 'X', serverMessage: () => null, withTunnel: (fn: () => unknown) => fn(), unlockPending: () => false}));
jest.mock('../../nav', () => ({useScreenActive: () => true}));

const target = {kind: 'chat' as const, chatId: 'c1', subChatId: 's1'};
const opened = {chatId: 'c1', subChatId: 's1', role: 'workspace', phase: 'ready'} as unknown as ChatView;
const instant = () => Promise.resolve();

describe('opening a conversation while the native owner is busy', () => {
  it('opens at once when the owner is free', async () => {
    const open = jest.fn().mockResolvedValue(opened);
    expect(await openNative(target, open, async () => null, instant)).toBe(opened);
    expect(open).toHaveBeenCalledTimes(1);
  });
  it('takes the chat the busy owner finished opening meanwhile instead of failing with BUSY', async () => {
    const open = jest.fn().mockRejectedValue({code: 'BUSY'});
    let polls = 0;
    const peek = async () => (++polls < 3 ? ({chatId: 'c1', subChatId: null} as unknown as ChatView) : opened);
    expect(await openNative(target, open, peek, instant)).toBe(opened);
    expect(polls).toBe(3);
  });
  it('never surfaces BUSY: after its limit the person gets the plain «too long», any other failure at once', async () => {
    const busy = jest.fn().mockRejectedValue({code: 'BUSY'});
    await expect(openNative(target, busy, async () => null, instant, -1)).rejects.toMatchObject({code: 'REQUEST_TIMEOUT'});
    const down = jest.fn().mockRejectedValue({code: 'NETWORK_UNCERTAIN'});
    await expect(openNative(target, down, async () => null, instant)).rejects.toMatchObject({code: 'NETWORK_UNCERTAIN'});
    expect(down).toHaveBeenCalledTimes(1);
  });
});

describe('one open per target', () => {
  it('two callers for the same chat (two screens, an effect that ran twice) share one native call and one result', async () => {
    let finish: (view: ChatView) => void = () => {};
    const open = jest.fn().mockImplementation(() => new Promise<ChatView>(resolve => {finish = resolve;}));
    const first = openNative(target, open, async () => null, instant), second = openNative(target, open, async () => null, instant);
    expect(second).toBe(first);
    finish(opened);
    await expect(first).resolves.toBe(opened);
    expect(open).toHaveBeenCalledTimes(1);
  });
  it('a different chat is its own call (native replaces the older one), and a settled open is forgotten so reopening works', async () => {
    const other = {kind: 'chat' as const, chatId: 'c2', subChatId: 's2'};
    const open = jest.fn().mockResolvedValue(opened);
    await Promise.all([openNative(target, open, async () => null, instant), openNative(other, open, async () => null, instant)]);
    expect(open).toHaveBeenCalledTimes(2);
    await openNative(target, open, async () => null, instant);
    expect(open).toHaveBeenCalledTimes(3);
  });
  it('an open that a newer open replaced fails with OPEN_SUPERSEDED at once (not retried, not BUSY)', async () => {
    const open = jest.fn().mockRejectedValue({code: 'OPEN_SUPERSEDED'});
    await expect(openNative(target, open, async () => null, instant)).rejects.toMatchObject({code: 'OPEN_SUPERSEDED'});
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('a task chat whose sub-chat was deleted', () => {
  const mockCall = call as jest.Mock;
  it('is redirected to the task\'s current sub-chat', async () => {
    mockCall.mockResolvedValueOnce({id: 't1', taskSubChatId: 's9'});
    await expect(currentTaskSubChat('c1', 's1')).resolves.toEqual({subChatId: 's9'});
    expect(mockCall).toHaveBeenCalledWith('projectOrchestrator.taskForChat', {chatId: 'c1'});
  });
  it('is redirected to the chat\'s own first sub-chat when the task row lost its sub-chat', async () => {
    mockCall.mockResolvedValueOnce({id: 't1', taskSubChatId: null});
    await expect(currentTaskSubChat('c1', 's1')).resolves.toEqual({subChatId: null});
  });
  it('has nowhere to go when the task still names the deleted one, is gone, or cannot be read', async () => {
    mockCall.mockResolvedValueOnce({id: 't1', taskSubChatId: 's1'});
    await expect(currentTaskSubChat('c1', 's1')).resolves.toBeNull();
    mockCall.mockResolvedValueOnce(null);
    await expect(currentTaskSubChat('c1', 's1')).resolves.toBeNull();
    mockCall.mockRejectedValueOnce({code: 'FORBIDDEN'});
    await expect(currentTaskSubChat('c1', 's1')).resolves.toBeNull();
  });
});
