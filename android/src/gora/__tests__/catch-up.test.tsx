/** 2.0.0-beta.60: the idle chat follows the server's revision (getMeta), in any finished phase, and again when the app comes back. */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {AppState} from 'react-native';
import type {ChatView} from '../contracts';

const mockCall = jest.fn(), mockRefresh = jest.fn(), mockReconnect = jest.fn(), mockGetChat = jest.fn();
jest.mock('../../native', () => ({
  bridge: {getChat: () => mockGetChat(), openChat: jest.fn(), openHub: jest.fn(), refreshHistory: () => mockRefresh(), reconnect: () => mockReconnect(), on: jest.fn(() => () => {})},
  call: (...args: unknown[]) => mockCall(...args), errorCode: (e: {code?: string}) => e?.code ?? 'X', withTunnel: (fn: () => unknown) => fn(),
}));
jest.mock('../../nav', () => ({useScreenActive: () => true}));
jest.mock('../device-actions', () => ({markSent: jest.fn(), useDeviceActions: () => ({chips: [], confirm: null})}));
jest.mock('../chat-offline', () => ({useChatResilience: () => {}}));

import {useNativeChat} from '../chat';
import {resetCapabilities} from '../capabilities';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const base = {chatId: 'c1', subChatId: 's1', role: 'chat', phase: 'completed', pending: false, runId: null, history: [], subChats: [{id: 's1', name: 'x'}], historyRevision: 5, draft: null, streamText: '', details: []} as unknown as ChatView;
let revision = 5, runs: unknown[] = [], metaError: {code: string} | null = null;
const flush = () => act(async () => {await Promise.resolve(); await Promise.resolve(); await Promise.resolve();});
const advance = async (ms: number) => {await act(async () => {jest.advanceTimersByTime(ms);}); await flush();};
/** Poll by poll (4 s each, the answer arrives between two polls): one look is made at a time, a tick that fires while the last look is unanswered is skipped. */
const polls = async (count: number) => {for (let i = 0; i < count; i++) await advance(4000);};

function Probe({watch = true}: {watch?: boolean}) {useNativeChat({kind: 'chat', chatId: 'c1', subChatId: 's1'}, {watchRuns: watch}); return null;}
let tree: renderer.ReactTestRenderer | null = null;
const mount = async (watch = true) => {await act(async () => {tree = renderer.create(<Probe watch={watch}/>);}); await flush();};

beforeEach(() => {
  jest.useFakeTimers(); resetCapabilities();
  revision = 5; runs = []; metaError = null;
  mockCall.mockReset(); mockRefresh.mockReset(); mockReconnect.mockReset(); mockGetChat.mockReset();
  mockGetChat.mockResolvedValue(base); mockRefresh.mockResolvedValue(base); mockReconnect.mockResolvedValue(base);
  mockCall.mockImplementation(async (path: string) => {
    if (path === 'runs.listActive') return runs;
    if (path === 'chats.getMeta') {if (metaError) throw metaError; return {subChats: [{id: 's1', messageRevision: revision}]};}
    return null;
  });
});
afterEach(() => {act(() => {tree?.unmount();}); tree = null; jest.useRealTimers();});

it('re-reads the newest page of a FINISHED chat when the server revision moved (a short turn from the desktop between two polls)', async () => {
  await mount();
  await advance(4000);
  expect(mockRefresh).not.toHaveBeenCalled();          // same revision: only the small getMeta was asked
  expect(mockReconnect).not.toHaveBeenCalled();
  revision = 7;
  await advance(4000);
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  expect(mockReconnect).not.toHaveBeenCalled();
});

it('attaches a run that is active elsewhere instead of re-reading', async () => {
  await mount();
  runs = [{id: 'r1'}]; revision = 6;
  await advance(4000);
  expect(mockReconnect).toHaveBeenCalledTimes(1);
  expect(mockRefresh).not.toHaveBeenCalled();
});

it('a chat that does not watch (the assistant overlay) stays quiet', async () => {
  await mount(false);
  revision = 9;
  await advance(8000);
  expect(mockRefresh).not.toHaveBeenCalled();
  expect(mockCall).not.toHaveBeenCalledWith('chats.getMeta', expect.anything(), expect.anything());
});

it('a server without getMeta falls back to a blind re-read every few polls', async () => {
  metaError = {code: 'PROCEDURE_MISSING'};
  await mount();
  await polls(7);
  expect(mockRefresh).not.toHaveBeenCalled();
  await advance(4000);
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  // and it stopped asking getMeta after learning it is missing
  const metaCalls = mockCall.mock.calls.filter(c => c[0] === 'chats.getMeta').length;
  await polls(3);
  expect(mockCall.mock.calls.filter(c => c[0] === 'chats.getMeta').length).toBe(metaCalls);
});

it('makes one look at a time: a tick that fires while the last look is still unanswered adds no request', async () => {
  let release!: (value: unknown[]) => void;
  mockCall.mockImplementation(async (path: string) => path === 'runs.listActive' ? new Promise(resolve => {release = resolve;}) : {subChats: [{id: 's1', messageRevision: 5}]});
  await mount();
  await advance(4000);                       // the first look starts and hangs
  const asked = mockCall.mock.calls.filter(c => c[0] === 'runs.listActive').length;
  await polls(3);
  expect(mockCall.mock.calls.filter(c => c[0] === 'runs.listActive').length).toBe(asked);
  await act(async () => {release([]);}); await flush();
  await advance(4000);
  expect(mockCall.mock.calls.filter(c => c[0] === 'runs.listActive').length).toBe(asked + 1);
});

it('catches up once when the app comes back to the foreground', async () => {
  let listener: ((state: string) => void) | null = null;
  const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, fn: (state: string) => void) => {listener = fn; return {remove: () => {}};}) as never);
  await mount();
  revision = 8;
  await act(async () => {listener?.('active');}); await flush(); await flush();
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  spy.mockRestore();
});
