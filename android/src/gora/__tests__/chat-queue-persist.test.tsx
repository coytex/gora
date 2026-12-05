/**
 * B-10 / C-05 (2026-12-02): the follow-ups queued behind a running answer live in the encrypted private store as well as in memory. They come back after
 * the process died, leave the mockStore only once the owner took their turn, and a failed flush after the screen is gone puts the text back instead of losing it.
 */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import type {ChatView} from '../contracts';

const mockStore = new Map<string, string>();
const mockSend = jest.fn(), mockEditDraft = jest.fn(), mockGetChat = jest.fn();
jest.mock('../../native', () => ({
  bridge: {
    getChat: () => mockGetChat(), openChat: jest.fn(), openHub: jest.fn(), refreshHistory: jest.fn(), reconnect: jest.fn(), on: jest.fn(() => () => {}),
    editDraft: (...a: unknown[]) => mockEditDraft(...a), send: () => mockSend(),
    readFormDraft: async (key: string) => mockStore.has(key) ? {title: '', body: mockStore.get(key), fields: {}, intent: null} : null,
    writeFormDraft: async (key: string, draft: {body: string}) => {mockStore.set(key, draft.body);},
    eraseFormDraft: async (key: string) => {mockStore.delete(key);},
  },
  call: jest.fn(async () => null), errorCode: (e: {code?: string}) => e?.code ?? 'X', serverMessage: () => null, withTunnel: (fn: () => unknown) => fn(),
}));
jest.mock('../../nav', () => ({useScreenActive: () => true}));
jest.mock('../device-actions', () => ({markSent: jest.fn(), useDeviceActions: () => ({chips: [], confirm: null})}));
jest.mock('../chat-offline', () => ({useChatResilience: () => {}}));

import {resetQueues, useNativeChat} from '../chat';
import {encodeQueue, decodeQueue, queueKey} from '../chat-queue';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const KEY = queueKey('c1', 's1') as string;
const idle = {chatId: 'c1', subChatId: 's1', role: 'workspace', phase: 'completed', pending: false, runId: null, canSend: true, unavailableReason: null, history: [], pendingMessage: null, subChats: [{id: 's1', name: 'x'}], draft: null, streamText: '', details: []} as unknown as ChatView;
const running = {...idle, phase: 'streaming'} as ChatView;
let api: ReturnType<typeof useNativeChat>;
function Probe() {api = useNativeChat({kind: 'chat', chatId: 'c1', subChatId: 's1'}); return null;}
let tree: renderer.ReactTestRenderer | null = null;
const flush = async () => {for (let i = 0; i < 6; i++) await act(async () => {await Promise.resolve();});};
const mount = async () => {await act(async () => {tree = renderer.create(<Probe/>);}); await flush();};
const stored = () => decodeQueue(mockStore.get(KEY)).map(item => item.text);
beforeEach(() => {resetQueues(); mockStore.clear(); mockSend.mockReset(); mockEditDraft.mockReset(); mockGetChat.mockReset(); mockEditDraft.mockResolvedValue({}); mockSend.mockResolvedValue(idle);});
afterEach(() => {act(() => {tree?.unmount();}); tree = null;});

it('keeps a follow-up queued behind a running answer in the private store', async () => {
  mockGetChat.mockResolvedValue(running);
  await mount();
  await act(async () => {await api.submit('позже');});
  await flush();
  expect(api.queue).toEqual(['позже']);
  expect(stored()).toEqual(['позже']);
});

it('brings a queue back after the process died, sends it once the answer is over and erases it after the owner took the turn', async () => {
  mockStore.set(KEY, encodeQueue([{text: 'после ответа', at: 1}]));
  mockGetChat.mockResolvedValue(idle);
  await mount();
  await flush();
  expect(mockEditDraft).toHaveBeenCalledWith('после ответа');
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockStore.has(KEY)).toBe(false);
});

it('does not send again a follow-up whose turn the owner already took (the process died right after the send)', async () => {
  mockStore.set(KEY, encodeQueue([{text: 'уже ушло', at: 1000}]));
  mockGetChat.mockResolvedValue({...idle, history: [{id: 'u1', role: 'user', text: 'уже ушло', details: [], at: '5000'}]});
  await mount();
  await flush();
  expect(mockSend).not.toHaveBeenCalled();
  expect(mockStore.has(KEY)).toBe(false);
});

it('a send that fails after the screen is gone puts the text back into the queue (never lost)', async () => {
  mockStore.set(KEY, encodeQueue([{text: 'не потерять', at: 1}]));
  mockGetChat.mockResolvedValue(idle);
  let fail!: (reason: unknown) => void;
  mockSend.mockReturnValue(new Promise((_, reject) => {fail = reject;}));
  await mount();
  await flush();
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(stored()).toEqual(['не потерять']);               // still in the mockStore while the owner has not answered
  act(() => {tree?.unmount();}); tree = null;
  await act(async () => {fail({code: 'NETWORK_UNCERTAIN'});});
  await flush();
  expect(stored()).toEqual(['не потерять']);               // back in the queue (and the mockStore), not dropped
});

it('a failed send while the screen lives returns the text to the composer and leaves the store', async () => {
  mockStore.set(KEY, encodeQueue([{text: 'вернётся в поле', at: 1}]));
  mockGetChat.mockResolvedValue(idle);
  mockSend.mockRejectedValue({code: 'NETWORK_UNCERTAIN'});
  await mount();
  await flush();
  expect(api.restored).toBe('вернётся в поле');
  expect(mockStore.has(KEY)).toBe(false);
});
