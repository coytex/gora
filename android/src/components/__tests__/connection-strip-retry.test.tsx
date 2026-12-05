/** D3 (2026-12-02): «Подключаемся…» never hides the retry for longer than 3 s, and not at all while an outage's failed attempt is behind it. */
import React from 'react';
import renderer, {act} from 'react-test-renderer';

let mockSession: Record<string, unknown> = {};
const mockReconnect = jest.fn();
jest.mock('../../gora/session', () => ({useSession: () => mockSession, reconnect: (...args: unknown[]) => mockReconnect(...args)}));

import {ConnectionStrip} from '../ConnectionStrip';
import {RETRY_VISIBLE_MS} from '../../gora/reconnect-view';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
let tree: renderer.ReactTestRenderer | null = null;
const mount = async () => {await act(async () => {tree = renderer.create(<ConnectionStrip/>);});};
const advance = async (ms: number) => {await act(async () => {jest.advanceTimersByTime(ms);});};
const retry = () => tree!.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel === 'Повторить');
const texts = () => tree!.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
beforeEach(() => {jest.useFakeTimers(); mockReconnect.mockReset();});
afterEach(() => {act(() => {tree?.unmount();}); tree = null; jest.useRealTimers();});

it('a plain «Подключаемся…» offers «Повторить» after 3 s, not before', async () => {
  mockSession = {phase: 'connecting', problem: null, busy: true, restoring: false};
  await mount();
  expect(texts()).toContain('Подключаемся…');
  expect(retry()).toHaveLength(0);
  await advance(RETRY_VISIBLE_MS - 100);
  expect(retry()).toHaveLength(0);
  await advance(200);
  expect(texts()).toContain('Подключаемся…');
  expect(retry().length).toBeGreaterThan(0);
});

it('during an outage (a failed attempt behind the restore) the retry is there from the first moment', async () => {
  mockSession = {phase: 'connecting', problem: 'NETWORK_UNCERTAIN', busy: true, restoring: true};
  await mount();
  expect(texts()).toContain('Подключаемся…');
  expect(retry().length).toBeGreaterThan(0);
  await act(async () => {retry()[0].props.onPress();});
  expect(mockReconnect).toHaveBeenCalledTimes(1);
});
