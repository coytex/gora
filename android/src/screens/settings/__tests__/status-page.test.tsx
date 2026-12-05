import React from 'react';
import renderer, {act} from 'react-test-renderer';

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockNav = {push: jest.fn(), pop: jest.fn(), pushMany: jest.fn(), popToRoot: jest.fn(), depth: 1, screens: () => [], popTo: () => false};
let mockResource: any = {};
const mockPaths: string[] = [];
let mockPoll: number | undefined;
jest.mock('../../../nav', () => ({useNav: () => mockNav, useScreenActive: () => true}));
jest.mock('../../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: (path: string | null, options?: {poll?: number}) => {
  if (path) mockPaths.push(path); mockPoll = options?.poll;
  return {data: null, error: '', code: undefined, status: 0, forbidden: null, loading: false, refreshing: false, stale: false, reload: jest.fn(), setData: jest.fn(), ...mockResource};
}}));
jest.mock('../../../gora/session', () => ({useSession: () => ({phase: 'connected', problem: null}), sessionNow: () => ({})}));

import {StatusScreen} from '../pages/StatusScreen';
import {resetAccess, setRole} from '../../../gora/device-access';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const GB = 1024 ** 3;
const status = (extra: Record<string, unknown> = {}) => ({at: Date.now() - 4000, memory: {heapUsed: 0.6 * GB, heapLimit: 2 * GB, rss: 1.1 * GB}, uptimeSec: 7200, runs: {active: 3, subagents: 1}, terminals: 1, mcp: {connected: ['a'], total: 2, checkedAt: 1}, servers: null, ...extra});
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const mounted: renderer.ReactTestRenderer[] = [];
const show = async () => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(<StatusScreen/>);}); mounted.push(tree); return tree;};
afterEach(() => {act(() => {mounted.splice(0).forEach(tree => tree.unmount());});});
beforeEach(() => {act(() => {resetAccess();}); mockResource = {}; mockPaths.length = 0; mockPoll = undefined;});

describe('«Состояние Gora» page', () => {
  it('reads system.status every ten seconds and writes runs, terminals, memory and MCP', async () => {
    mockResource = {data: status()};
    const all = texts(await show());
    expect(mockPaths[0]).toMatch(/^system\.status/); expect(mockPoll).toBe(10_000);
    expect(all).toEqual(expect.arrayContaining(['В работе', '3', 'Терминалы', 'Память сервера', '30%', 'MCP-серверы', '1 из 2']));
    expect(all.some(line => /Памяти на сервере остаётся мало/.test(line))).toBe(false);
  });
  it('shows the calm warning only above the memory threshold', async () => {
    mockResource = {data: status({memory: {heapUsed: 1.8 * GB, heapLimit: 2 * GB, rss: 2.4 * GB}})};
    expect(texts(await show()).some(line => /Памяти на сервере остаётся мало/.test(line))).toBe(true);
  });
  it('a server without the procedure gets one quiet sentence, no error', async () => {
    mockResource = {data: null, error: 'x', code: 'PROCEDURE_MISSING'};
    const all = texts(await show());
    expect(all).toContain('Этот сервер ещё не отдаёт своё состояние. Обновите Gora на сервере.'); expect(all).not.toContain('Не удалось');
  });
  it('an answer of an unknown shape draws no rows', async () => {
    mockResource = {data: {at: 1}};
    const all = texts(await show()); expect(all).toContain('Состояние сервера прочитать не удалось.'); expect(all).not.toContain('В работе');
  });
  it('a role without the Настройки area does not call the server at all', async () => {
    act(() => {setRole({preset: 'viewer', areas: {chats: 'read', projects: 'read', terminal: 'none', files: 'read', hub: 'read', settings: 'none', devices: 'none', mac: 'none', vault: 'none'}} as never);});
    await show(); expect(mockPaths.filter(path => path.startsWith('system.status'))).toEqual([]);
  });
});
