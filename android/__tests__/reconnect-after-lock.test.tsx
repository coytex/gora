import React from 'react';
import {AppState} from 'react-native';
import TestRenderer, {act} from 'react-test-renderer';

const mockReconnect = jest.fn(), mockUnlock = jest.fn();
jest.mock('../src/gora/session', () => ({
  reconnect: (...a: unknown[]) => mockReconnect(...a), unlockAndRestore: (...a: unknown[]) => mockUnlock(...a),
  useSession: () => ({phase: 'locked', busy: false, restoring: false, problem: null, identity: null, serverLabel: '', enrollmentsCount: 1}),
  wasLockedHere: () => true,
}));
jest.mock('../src/native', () => ({bridge: {listEnrollments: async () => [], removeEnrollment: async () => {}}, errorText: String}));
jest.mock('../src/gora/secure-screen', () => ({useSecureScreen: () => {}}));
jest.mock('../src/components/AiMark', () => ({AiMarkTile: () => null}));
jest.mock('../src/screens/PairingScreen', () => ({PairingScreen: () => null}));
jest.mock('../src/ui', () => ({Button: () => null, HairRow: () => null, Sheet: () => null, useConfirm: () => ({ask: () => {}, element: null})}));

import {Reconnect} from '../src/screens/Reconnect';

describe('Reconnect after a device lock', () => {
  it('retries by itself when the app comes back to the front, even if it mounted while in the background', async () => {
    Object.defineProperty(AppState, 'currentState', {value: 'background', configurable: true});
    let listener: ((state: string) => void) | null = null;
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, handler: (state: string) => void) => {listener = handler; return {remove: () => {}};}) as never);
    mockReconnect.mockResolvedValue('LOCKED');
    await act(async () => {TestRenderer.create(<Reconnect/>);});
    expect(mockReconnect).toHaveBeenCalledTimes(1);            // the first try ran under the keyguard and was told LOCKED
    mockReconnect.mockResolvedValue(null);
    await act(async () => {listener!('active');});              // the phone is unlocked, Gora is in front again
    expect(mockReconnect).toHaveBeenCalledTimes(2);
    expect(mockUnlock).not.toHaveBeenCalled();                 // no button press, no prompt
    spy.mockRestore();
  });

  it('and also when the app came to the front while the first try was still waiting (frozen timers)', async () => {
    Object.defineProperty(AppState, 'currentState', {value: 'background', configurable: true});
    let listener: ((state: string) => void) | null = null;
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, handler: (state: string) => void) => {listener = handler; return {remove: () => {}};}) as never);
    let settle!: (code: string | null) => void;
    mockReconnect.mockReset(); mockReconnect.mockReturnValueOnce(new Promise(resolve => {settle = resolve;}));
    await act(async () => {TestRenderer.create(<Reconnect/>);});
    expect(mockReconnect).toHaveBeenCalledTimes(1);
    Object.defineProperty(AppState, 'currentState', {value: 'active', configurable: true});
    mockReconnect.mockResolvedValue(null);
    await act(async () => {listener!('active');});              // ignored: the first try has not finished
    expect(mockReconnect).toHaveBeenCalledTimes(1);
    await act(async () => {settle('LOCKED');});                  // the first try ends with LOCKED: the owner must not be left on the lock screen
    expect(mockReconnect).toHaveBeenCalledTimes(2);
    expect(mockUnlock).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
