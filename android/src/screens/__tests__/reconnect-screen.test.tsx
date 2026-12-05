/** D3 (2026-12-02): the splash «Подключаемся к Gora» keeps «Повторить сейчас» within 3 s, also during an outage, and the press skips the wait. */
import React from 'react';
import renderer, {act} from 'react-test-renderer';

const mockReconnect = jest.fn();
let mockSession = {busy: false, restoring: false, phase: 'locked', problem: null as string | null, enrollmentsCount: 1, serverLabel: 'srv', deviceSecure: true};
jest.mock('../../gora/session', () => ({
  reconnect: (...args: unknown[]) => mockReconnect(...args), unlockAndRestore: jest.fn(), useSession: () => mockSession, wasLockedHere: () => false,
}));
jest.mock('../../gora/secure-screen', () => ({useSecureScreen: () => {}}));
jest.mock('../../components/AiMark', () => ({AiMarkTile: () => null}));
jest.mock('../PairingScreen', () => ({PairingScreen: () => null}));
jest.mock('../../native', () => ({bridge: {listEnrollments: jest.fn(), removeEnrollment: jest.fn(), switchEnrollment: jest.fn(), openSecuritySettings: jest.fn()}, errorText: (code: string) => `текст:${code}`}));

import {Reconnect} from '../Reconnect';
import {RETRY_VISIBLE_MS} from '../../gora/reconnect-view';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const flush = () => act(async () => {for (let i = 0; i < 8; i++) await Promise.resolve();});
const advance = async (ms: number) => {await act(async () => {jest.advanceTimersByTime(ms);}); await flush();};
let tree: renderer.ReactTestRenderer | null = null;
const mount = async () => {await act(async () => {tree = renderer.create(<Reconnect/>);}); await flush();};
const titles = () => tree!.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const retryButtons = () => tree!.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel === 'Повторить сейчас');

beforeEach(() => {jest.useFakeTimers(); mockReconnect.mockReset(); mockSession = {...mockSession, busy: false, restoring: false, phase: 'locked', problem: null};});
afterEach(() => {act(() => {tree?.unmount();}); tree = null; jest.useRealTimers();});

it('a connect that takes long shows «Повторить сейчас» after 3 s, not before', async () => {
  mockReconnect.mockReturnValue(new Promise(() => {}));   // the tunnel never answers
  await mount();
  expect(titles()).toContain('Подключаемся к Gora');
  expect(retryButtons()).toHaveLength(0);
  await advance(RETRY_VISIBLE_MS - 100);
  expect(retryButtons()).toHaveLength(0);
  await advance(200);
  expect(titles()).toContain('Подключаемся к Gora');
  expect(retryButtons().length).toBeGreaterThan(0);
});

it('during an outage the button is there in every phase of the loop, the working one included', async () => {
  let release!: (code: string) => void;
  mockReconnect.mockRejectedValue(new Error('unused'));
  mockReconnect.mockImplementationOnce(async () => 'NETWORK_UNCERTAIN');
  mockReconnect.mockImplementation(() => new Promise<string>(resolve => {release = resolve;}));
  await mount();
  expect(titles()).toContain('Нет связи');                  // the first try failed: offline, button on the screen
  expect(retryButtons().length).toBeGreaterThan(0);
  await advance(2100);                                        // the quiet retry starts: «working» again
  expect(titles()).toContain('Подключаемся к Gora');
  expect(retryButtons().length).toBeGreaterThan(0);           // the outage's second try never hides it behind the spinner
  await act(async () => {release('NETWORK_UNCERTAIN');}); await flush();
});

it('pressing it while an attempt runs starts the next attempt the moment this one ends (the wait is skipped)', async () => {
  const waits: Array<(code: string | null) => void> = [];
  mockReconnect.mockImplementationOnce(async () => 'NETWORK_UNCERTAIN');
  mockReconnect.mockImplementation(() => new Promise<string | null>(resolve => {waits.push(resolve);}));
  await mount();
  await advance(2100);                                        // second attempt running
  expect(waits).toHaveLength(1);
  await act(async () => {retryButtons()[0].props.onPress();}); await flush();
  expect(waits).toHaveLength(1);                              // nothing started in parallel
  await act(async () => {waits[0]('NETWORK_UNCERTAIN');}); await flush();
  expect(waits).toHaveLength(2);                              // the next one started at once, without the 4 s pause
});
