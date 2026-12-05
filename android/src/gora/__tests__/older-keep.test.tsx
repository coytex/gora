/** 2.0.0-beta.60: the server revision grows with every turn; the pages the reader loaded must survive it (only a rewrite drops them). */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import type {ChatView, TranscriptMessage} from '../contracts';

const mockOlder = jest.fn(), mockRefresh = jest.fn(async () => ({}));
jest.mock('../../native', () => ({
  bridge: {olderMessages: (...args: unknown[]) => mockOlder(...args), refreshHistory: () => mockRefresh(), reconnect: jest.fn(async () => ({})), getChat: jest.fn(), on: jest.fn(() => () => {})},
  call: jest.fn(), errorCode: () => '', withTunnel: (fn: () => unknown) => fn(),
}));
jest.mock('../../nav', () => ({useScreenActive: () => true}));
jest.mock('../device-actions', () => ({markSent: jest.fn(), useDeviceActions: () => ({chips: [], confirm: null})}));

import {useOlderHistory} from '../chat';

const msg = (n: number, id = `m${n}`): TranscriptMessage => ({id, role: n % 2 ? 'assistant' : 'user', text: `t${n}`, details: []});
const page = (start: number, end: number, revision = 1) => ({messages: Array.from({length: end - start}, (_, i) => msg(start + i)), start, hasMore: start > 0, revision});
const view = (historyStart: number, count: number, historyRevision: number, edit?: (m: TranscriptMessage[]) => TranscriptMessage[]): ChatView =>
  ({subChatId: 's1', historyStart, hasOlder: historyStart > 0, historyRevision, history: (edit ?? ((m: TranscriptMessage[]) => m))(Array.from({length: count}, (_, i) => msg(historyStart + i)))} as unknown as ChatView);

let latest!: ReturnType<typeof useOlderHistory>;
function Probe({chat}: {chat: ChatView}) {latest = useOlderHistory(chat); return null;}
const tick = () => act(async () => {await new Promise(resolve => setTimeout(resolve, 0));});

beforeEach(() => {mockOlder.mockReset(); mockRefresh.mockClear();});

it('keeps the older pages the reader loaded when an answer arrives (revision +2, newest page one turn further)', async () => {
  mockOlder.mockImplementation(async (_s: string, before: number) => before === 10 ? page(6, 10, 4) : page(0, 0, 4));
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<Probe chat={view(10, 4, 4)}/>);});
  await act(async () => {await latest.loadOlder();});
  expect(latest.messages.map(m => m.id)).toEqual(['m6', 'm7', 'm8', 'm9', 'm10', 'm11', 'm12', 'm13']);
  // the turn finishes: two more messages, revision 4 -> 6, the newest page keeps its start (4 messages shown, then 6)
  await act(async () => {tree.update(<Probe chat={view(10, 6, 6)}/>);});
  await tick();
  expect(latest.messages.map(m => m.id)).toEqual(['m6', 'm7', 'm8', 'm9', 'm10', 'm11', 'm12', 'm13', 'm14', 'm15']);
  expect(latest.indexes.get('m6')).toBe(6);
  expect(mockOlder).toHaveBeenCalledTimes(1);
});

it('drops the older pages when the transcript was rewound (the loaded range is past the new end)', async () => {
  mockOlder.mockImplementation(async (_s: string, before: number) => before === 10 ? page(6, 10, 4) : page(0, 0, 4));
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<Probe chat={view(10, 4, 4)}/>);});
  await act(async () => {await latest.loadOlder();});
  expect(latest.messages).toHaveLength(8);
  // rewind to 9 messages: the newest page now starts at 5
  await act(async () => {tree.update(<Probe chat={view(5, 4, 5)}/>);});
  await tick();
  expect(latest.messages.map(m => m.id)).toEqual(['m5', 'm6', 'm7', 'm8']);
});

it('drops the older pages when the messages where they meet changed (an edit)', async () => {
  mockOlder.mockImplementation(async (_s: string, before: number) => before === 10 ? page(6, 10, 4) : page(0, 0, 4));
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<Probe chat={view(8, 6, 4)}/>);});   // newest page overlaps 8..14
  await act(async () => {await latest.loadOlder();});
  await act(async () => {tree.update(<Probe chat={view(8, 6, 5, m => [{...m[0], id: 'edited'}, ...m.slice(1)])}/>);});
  await tick();
  expect(latest.messages.map(m => m.id)[0]).toBe('edited');
  expect(latest.messages.some(m => m.id === 'm6')).toBe(false);
});

it('an older page read at a newer revision than the page on screen asks for a fresh newest page and keeps what is loaded', async () => {
  mockOlder.mockImplementation(async (_s: string, before: number) => before === 10 ? page(6, 10, 4) : page(2, 6, 9));
  await act(async () => {renderer.create(<Probe chat={view(10, 4, 4)}/>);});
  await act(async () => {await latest.loadOlder();});
  expect(latest.messages.map(m => m.id)[0]).toBe('m6');
  await act(async () => {await latest.loadOlder();});          // answered at revision 9: not this page's world
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  expect(latest.messages.map(m => m.id)[0]).toBe('m6');
});
