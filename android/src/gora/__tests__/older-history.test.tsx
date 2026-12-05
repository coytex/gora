/** CONTRACT C1: compact pages are cut by size, so the gap between the loaded pages and the newest page is filled page by page. */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import type {ChatView, TranscriptMessage} from '../contracts';

const mockOlder = jest.fn();
jest.mock('../../native', () => ({
  bridge: {olderMessages: (...args: unknown[]) => mockOlder(...args), reconnect: jest.fn(async () => ({})), getChat: jest.fn(), on: jest.fn(() => () => {})},
  call: jest.fn(), errorCode: () => '', withTunnel: (fn: () => unknown) => fn(),
}));
jest.mock('../../nav', () => ({useScreenActive: () => true}));
jest.mock('../device-actions', () => ({markSent: jest.fn(), useDeviceActions: () => ({chips: [], confirm: null})}));

import {useOlderHistory} from '../chat';

const msg = (n: number): TranscriptMessage => ({id: `m${n}`, role: n % 2 ? 'assistant' : 'user', text: `t${n}`, details: []});
const page = (start: number, end: number) => ({messages: Array.from({length: end - start}, (_, i) => msg(start + i)), start, hasMore: start > 0, revision: 1});
const view = (historyStart: number, count: number): ChatView => ({subChatId: 's1', historyStart, hasOlder: historyStart > 0, historyRevision: 1, history: Array.from({length: count}, (_, i) => msg(historyStart + i))} as unknown as ChatView);

let latest!: ReturnType<typeof useOlderHistory>;
function Probe({chat}: {chat: ChatView}) {latest = useOlderHistory(chat); return null;}
const tick = () => act(async () => {await new Promise(resolve => setTimeout(resolve, 0));});

it('walks back through cut pages until the gap is covered and numbers every message', async () => {
  mockOlder.mockImplementation(async (_sub: string, before: number) => before === 10 ? page(6, 10) : before === 16 ? page(13, 16) : before === 13 ? page(10, 13) : page(0, 0));
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<Probe chat={view(10, 2)}/>);});
  await act(async () => {await latest.loadOlder();});
  expect(latest.messages.map(m => m.id)).toEqual(['m6', 'm7', 'm8', 'm9', 'm10', 'm11']);
  // two new turns: the newest page now starts at 16
  await act(async () => {tree.update(<Probe chat={view(16, 2)}/>);});
  await tick(); await tick(); await tick();
  expect(latest.messages.map(m => m.id)).toEqual(['m6', 'm7', 'm8', 'm9', 'm10', 'm11', 'm12', 'm13', 'm14', 'm15', 'm16', 'm17']);
  expect(latest.indexes.get('m6')).toBe(6);
  expect(latest.indexes.get('m13')).toBe(13);
  expect(latest.indexes.get('m17')).toBe(17);
  expect(mockOlder).toHaveBeenCalledWith('s1', 13, 3);
});

it('keeps the very same message array while nothing changed (typing in the composer must not re-render every row)', async () => {
  mockOlder.mockResolvedValue(page(0, 0));
  const chat = view(10, 3);
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<Probe chat={chat}/>);});
  const first = latest.messages;
  await act(async () => {tree.update(<Probe chat={chat}/>);});
  expect(latest.messages).toBe(first);
  await act(async () => {tree.update(<Probe chat={{...chat, history: [...chat.history, msg(13)]}}/>);});
  expect(latest.messages).not.toBe(first);
  expect(latest.messages).toHaveLength(4);
});
