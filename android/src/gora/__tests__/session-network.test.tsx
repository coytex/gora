import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Text} from 'react-native';
import type {ChatView} from '../contracts';

const mockRead = jest.fn(); const mockWrite = jest.fn(async (..._args: unknown[]) => {});
jest.mock('../../native', () => ({bridge: {readFormDraft: (...a: unknown[]) => mockRead(...a), writeFormDraft: (...a: unknown[]) => mockWrite(...a)}}));

import {OFFLINE_TEXT, RETRY_DELAYS, isOfflineProblem, quietRetriesExhausted, retriesQuietly, retryDelay} from '../reconnect';
import {ERRORS_RU} from '../errors-ru';
import {SNAPSHOT_TTL_MS, buildScreen, cleanDescriptor, consumeRestored, slimTask, decodeSnapshot, describeElement, encodeSnapshot, registerBuilder, registerScreen, type NavSnapshot} from '../restore';
import {HUB_KEY, UNCONFIRMED_TTL_MS, applyActive, checkLive, clearLive, confirmLive, dropUnconfirmed, isChatLive, liveRefs, liveSnapshot, pruneLive, restoreLive, setChatLive, useLiveCheck} from '../live-chats';
import {forgetNavState, hydrateNav, navSnapshot, rememberStack, rememberTab, resetNavState, touchNav} from '../nav-state';
import {useChatResilience, waitsForNetwork} from '../chat-offline';

const TABS = ['home', 'chats', 'spaces', 'more'];

describe('offline wording and retry', () => {
  it('says the phone has no link, never that the server continues', () => {
    expect(OFFLINE_TEXT).toBe('Нет связи, повторяем…');
    expect(ERRORS_RU.NETWORK_UNCERTAIN).toBe(OFFLINE_TEXT);
    // Outside a chat nothing retries these by itself, so they must not say «повторяем».
    for (const code of ['STREAM_CLOSED', 'TUNNEL_CLOSED']) {expect(ERRORS_RU[code]).not.toBe(OFFLINE_TEXT); expect(ERRORS_RU[code]).not.toContain('повторяем');}
    expect(ERRORS_RU.CONNECTION_KEY_OR_STORAGE_FAILED).not.toBe(OFFLINE_TEXT);
  });
  it('retries quietly only for network codes, never for a key problem', () => {
    expect(retriesQuietly('NETWORK_UNCERTAIN')).toBe(true);
    expect(retriesQuietly('TUNNEL_CLOSED')).toBe(true);
    expect(retriesQuietly('CONNECTION_KEY_OR_STORAGE_FAILED')).toBe(false);
    expect(retriesQuietly('LOCKED')).toBe(false);
    expect(retriesQuietly(null)).toBe(false);
    expect(isOfflineProblem('BUSY')).toBe(false);
    expect(isOfflineProblem('STREAM_CLOSED')).toBe(true);
  });
  it('offers «Подключить заново» after about a minute of quiet retries', () => {
    expect(quietRetriesExhausted(0)).toBe(false);
    expect(quietRetriesExhausted(4)).toBe(false);
    expect(quietRetriesExhausted(5)).toBe(true);
    expect(RETRY_DELAYS.slice(0, 4).reduce((sum, ms) => sum + ms, 0)).toBeGreaterThanOrEqual(25000);
  });
  it('backs off and then holds the last delay', () => {
    expect(retryDelay(0)).toBe(RETRY_DELAYS[0]);
    expect(retryDelay(3)).toBe(15000);
    expect(retryDelay(99)).toBe(30000);
    expect(retryDelay(-1)).toBe(2000);
  });
});

describe('screen snapshot', () => {
  const chat = {kind: 'chat', chatId: 'c1', subChatId: null, title: 'Идеи'} as const;
  const snap = (patch: Partial<NavSnapshot> = {}): NavSnapshot => ({v: 1, at: Date.now(), tab: 'chats', stacks: {chats: [chat]}, live: [{key: 'c1', subChatId: 's1'}], ...patch});
  it('round-trips tab, open chats and live marks', () => {
    expect(decodeSnapshot(encodeSnapshot(snap()), TABS)).toEqual(snap({at: expect.any(Number)} as never));
  });
  it('drops an old snapshot, an unknown tab, garbage and broken descriptors', () => {
    expect(decodeSnapshot(encodeSnapshot(snap({at: Date.now() - SNAPSHOT_TTL_MS - 1000})), TABS)).toBeNull();
    expect(decodeSnapshot('nope', TABS)).toBeNull();
    expect(decodeSnapshot(null, TABS)).toBeNull();
    expect(decodeSnapshot(JSON.stringify({...snap(), tab: 'zzz'}), TABS)?.tab).toBe('home');
    const bad = decodeSnapshot(JSON.stringify({...snap(), stacks: {chats: [{kind: 'chat', chatId: 5}, {kind: 'x'}, chat]}}), TABS);
    expect(bad?.stacks.chats).toEqual([chat]);
    expect(cleanDescriptor({kind: 'task', task: {id: 't'}, project: 'p'})).toBeNull();
    expect(cleanDescriptor({kind: 'task', task: {id: 't', taskChatId: 'c', projectId: 'p'}, project: 'P'})).toMatchObject({kind: 'task', fromProject: false});
  });
  it('keeps the tab when a huge task screen has to be dropped', () => {
    const task = {kind: 'task', task: {id: 't', taskChatId: 'c', projectId: 'p', blob: 'x'.repeat(70000)}, project: 'P'} as never;
    const text = encodeSnapshot(snap({stacks: {projects: [task]}}));
    expect(decodeSnapshot(text, TABS)?.tab).toBe('chats');
  });
  it('saves only the short scalar fields of a task, never nested data', () => {
    const slim = slimTask({id: 't', taskChatId: 'c', projectId: 'p', status: 'running', n: 3, ok: true, none: null, goal: 'g'.repeat(5000), steps: [{a: 1}], report: {text: 'secret'}});
    expect(slim).toEqual({id: 't', taskChatId: 'c', projectId: 'p', status: 'running', n: 3, ok: true, none: null, goal: 'g'.repeat(200)});
    const kept = cleanDescriptor({kind: 'task', task: {id: 't', taskChatId: 'c', projectId: 'p', report: {text: 'x'.repeat(9000)}}, project: 'P'});
    expect(kept).toMatchObject({kind: 'task', task: {id: 't', taskChatId: 'c', projectId: 'p'}});
    expect(JSON.stringify(kept)).not.toContain('report');
  });
  it('remembers which chats a restore brought back, once', () => {
    buildScreen({kind: 'chat', chatId: 'gone', subChatId: null, title: 'T'});
    expect(consumeRestored('gone')).toBe(true);
    expect(consumeRestored('gone')).toBe(false);
    expect(consumeRestored('never-restored')).toBe(false);
  });
  it('rebuilds a registered screen from its descriptor and describes a pushed element', () => {
    const Fake = ({chatId}: {chatId: string}) => <Text>{chatId}</Text>;
    registerScreen(Fake, props => ({kind: 'chat', chatId: props.chatId, subChatId: null, title: 'T'}));
    registerBuilder('chat', d => <Fake chatId={d.chatId}/>);
    const d = describeElement(<Fake chatId="abc"/>);
    expect(d).toEqual({kind: 'chat', chatId: 'abc', subChatId: null, title: 'T'});
    expect(describeElement(<Text>x</Text>)).toBeNull();
    const built = buildScreen(d!) as React.ReactElement<{chatId: string}>;
    expect(built.props.chatId).toBe('abc');
  });
});

describe('navigation memory across the PIN screen and a cold start', () => {
  beforeEach(() => {resetNavState(); mockRead.mockReset(); mockWrite.mockClear(); jest.useFakeTimers();});
  afterEach(() => jest.useRealTimers());
  it('keeps the memory copy for the same account (lock/PIN remounts the tabs)', async () => {
    mockRead.mockResolvedValue(null);
    await hydrateNav('a');
    rememberTab('chats');
    rememberStack('chats', [{kind: 'hub'}]);
    const again = await hydrateNav('a');
    expect(again?.tab).toBe('chats');
    expect(again?.stacks.chats).toEqual([{kind: 'hub'}]);
    expect(mockRead).toHaveBeenCalledTimes(1);
  });
  it('saves encrypted state shortly after a change and restores it after a cold start', async () => {
    mockRead.mockResolvedValue(null);
    await hydrateNav('a');
    rememberTab('chats'); rememberStack('chats', [{kind: 'chat', chatId: 'c1', subChatId: null, title: 'Идеи'}]);
    jest.advanceTimersByTime(600);
    expect(mockWrite).toHaveBeenCalledTimes(1);
    const body = (mockWrite.mock.calls[0] as unknown as [string, {body: string}])[1].body;
    resetNavState();
    mockRead.mockResolvedValue({body});
    const cold = await hydrateNav('a');
    expect(cold?.tab).toBe('chats');
    expect(cold?.stacks.chats?.[0]).toMatchObject({kind: 'chat', chatId: 'c1'});
  });
  it('starts clean for another account', async () => {
    mockRead.mockResolvedValue(null);
    await hydrateNav('a'); rememberTab('more');
    const other = await hydrateNav('b');
    expect(other).toBeNull();
    expect(navSnapshot()).toBeNull();
  });
  it('forgets the memory copy and the saved one when the phone is disconnected', async () => {
    mockRead.mockResolvedValue(null);
    await hydrateNav('a'); rememberTab('chats');
    jest.advanceTimersByTime(600); mockWrite.mockClear();
    const done = forgetNavState();
    await jest.advanceTimersByTimeAsync(10);
    await done;
    expect(navSnapshot()).toBeNull();
    expect(mockWrite).toHaveBeenCalledTimes(1);
    expect((mockWrite.mock.calls[0] as unknown as [string, {body: string}])[1].body).toBe('');
    expect(decodeSnapshot('', TABS)).toBeNull();
  });
  it('counts use, not only navigation: coming back refreshes the saved time', async () => {
    mockRead.mockResolvedValue(null);
    await hydrateNav('a'); rememberTab('chats');
    jest.advanceTimersByTime(600); mockWrite.mockClear();
    touchNav(); jest.advanceTimersByTime(600);
    expect(mockWrite).toHaveBeenCalledTimes(1);
  });
  it('a failing read never blocks the app', async () => {
    mockRead.mockRejectedValue(new Error('LOCKED'));
    await expect(hydrateNav('a')).resolves.toBeNull();
  });
});

describe('live answer marks', () => {
  beforeEach(() => clearLive());
  it('marks, unmarks and restores marks from a saved screen', () => {
    setChatLive('c1', 's1', true); setChatLive(HUB_KEY, 'h1', true);
    expect(liveRefs()).toEqual([{key: 'c1', subChatId: 's1'}, {key: HUB_KEY, subChatId: 'h1'}]);
    setChatLive('c1', 's1', false);
    expect(isChatLive('c1')).toBe(false);
    restoreLive([{key: 'c9', subChatId: 's9'}]);
    expect(isChatLive('c9')).toBe(true);
  });
  it('drops marks whose run is over, keeps them when the check fails offline', async () => {
    setChatLive('c1', 's1', true); setChatLive('c2', 's2', true); setChatLive('c3', 's3', true);
    await confirmLive(async sub => { if (sub === 's1') return [{id: 'r'}]; if (sub === 's2') return []; throw new Error('NETWORK_UNCERTAIN'); });
    expect(isChatLive('c1')).toBe(true);
    expect(isChatLive('c2')).toBe(false);
    expect(isChatLive('c3')).toBe(true);
  });
});

describe('live marks and the list poll', () => {
  beforeEach(() => clearLive());
  it('hands out the same snapshot until something changes', () => {
    setChatLive('c1', 's1', true);
    const first = liveSnapshot();
    expect(liveSnapshot()).toBe(first);
    setChatLive('c2', 's2', true);
    expect(liveSnapshot()).not.toBe(first);
  });
  it('asks the server once per check no matter how often the screen re-renders', async () => {
    jest.useFakeTimers();
    setChatLive('c1', 's1', true);
    const listActive = jest.fn(async (_sub?: string) => [{id: 'r', subChatId: 's1'}]);
    function Probe({n}: {n: number}) {useLiveCheck(true, sub => listActive(sub)); return <Text>{n}</Text>;}
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<Probe n={0}/>);});
    for (let n = 1; n <= 8; n++) await act(async () => {tree.update(<Probe n={n}/>);});
    expect(listActive).toHaveBeenCalledTimes(1);
    await act(async () => {jest.advanceTimersByTime(6100);});
    expect(listActive).toHaveBeenCalledTimes(2);
    await act(async () => {tree.unmount();});
    await act(async () => {jest.advanceTimersByTime(20000);});
    expect(listActive).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });
  it('shows a run that was started elsewhere in a chat this phone knows, and clears it when it ends', async () => {
    setChatLive('c1', 's1', true); setChatLive('c1', 's1', false);   // opened here once, nothing running
    expect(isChatLive('c1')).toBe(false);
    await checkLive(async () => [{id: 'r', subChatId: 's1'}]);       // the desktop started a run
    expect(isChatLive('c1')).toBe(true);
    await checkLive(async () => []);
    expect(isChatLive('c1')).toBe(false);
  });
  it('keeps the marks when the check fails, falls back to per-chat questions on an older server', async () => {
    setChatLive('c1', 's1', true);
    await checkLive(async () => {throw new Error('NETWORK_UNCERTAIN');});
    expect(isChatLive('c1')).toBe(true);
    const asked: Array<string | undefined> = [];
    await checkLive(async sub => {asked.push(sub); if (!sub) throw new Error('INPUT'); return [];});
    expect(asked).toEqual([undefined, 's1']);
    expect(isChatLive('c1')).toBe(false);
  });
  it('drops marks without a sub-chat after a while and when the chat view goes away', () => {
    const now = Date.now();
    setChatLive('c1', null, true, now); setChatLive('c2', null, true, now); setChatLive('c3', 's3', true, now);
    pruneLive(now + UNCONFIRMED_TTL_MS - 1000);
    expect(isChatLive('c1')).toBe(true);
    pruneLive(now + UNCONFIRMED_TTL_MS + 1000);
    expect(isChatLive('c1')).toBe(false);
    expect(isChatLive('c3')).toBe(true);
    setChatLive('c4', null, true); dropUnconfirmed('c4'); dropUnconfirmed('c3');
    expect(isChatLive('c4')).toBe(false);
    expect(isChatLive('c3')).toBe(true);
    applyActive([]);
    expect(isChatLive('c3')).toBe(false);
  });
});

describe('chat resilience hook', () => {
  const view = (patch: Partial<ChatView>) => ({chatId: 'c1', subChatId: 's1', role: 'workspace', phase: 'paused', pending: true, runId: 'r', problem: 'NETWORK_UNCERTAIN', ...patch} as unknown as ChatView);
  it('waits for the network only when a run is cut by a network code', () => {
    expect(waitsForNetwork(view({}))).toBe(true);
    expect(waitsForNetwork(view({problem: 'REPLAY_GAP'}))).toBe(false);
    expect(waitsForNetwork(view({problem: null}))).toBe(false);
    expect(waitsForNetwork(view({pending: false, runId: null, phase: 'ready'}))).toBe(false);
  });
  it('retries by itself with growing delays and marks the chat live', async () => {
    jest.useFakeTimers(); clearLive();
    const retry = jest.fn(async () => {});
    function Probe({v}: {v: ChatView}) {useChatResilience(v, true, retry, false, true); return null;}
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<Probe v={view({})}/>);});
    expect(isChatLive('c1')).toBe(true);
    await act(async () => {jest.advanceTimersByTime(1900);}); expect(retry).toHaveBeenCalledTimes(0);
    await act(async () => {jest.advanceTimersByTime(200);}); expect(retry).toHaveBeenCalledTimes(1);
    await act(async () => {tree.update(<Probe v={view({phase: 'paused', problem: 'TUNNEL_CLOSED'})}/>);});
    await act(async () => {jest.advanceTimersByTime(3900);}); expect(retry).toHaveBeenCalledTimes(1);
    await act(async () => {jest.advanceTimersByTime(200);}); expect(retry).toHaveBeenCalledTimes(2);
    await act(async () => {tree.unmount();});
    jest.useRealTimers();
  });
});
