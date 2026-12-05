/** The screen-lock prompt policy of the reconnect flow (src/gora/session.ts): ask only when the native side says a confirmation is needed. */
const mockRestore = jest.fn(), mockRequestUnlock = jest.fn(), mockKeyguardLocked = jest.fn();
jest.mock('../src/native', () => ({
  bridge: {restore: (...a: unknown[]) => mockRestore(...a), requestUnlock: (...a: unknown[]) => mockRequestUnlock(...a), on: () => () => {}, getSession: async () => ({})},
  errorCode: (failure: {code?: string}) => failure?.code ?? 'UNKNOWN',
  setTunnelReviver: () => {},
}));
jest.mock('../src/gora/assistant', () => ({assistant: {keyguardLocked: (...a: unknown[]) => mockKeyguardLocked(...a)}}));
jest.mock('../src/api', () => ({forgetResponses: () => {}}));
jest.mock('../src/gora/nav-state', () => ({forgetNavState: async () => {}}));
jest.mock('../src/gora/phone-pairing', () => ({decodePairingPayload: () => null}));
jest.mock('../src/gora/pairingCodec', () => ({ensurePairingCodecs: () => {}}));

import {AppState} from 'react-native';
import {reconnect, unlockAndRestore} from '../src/gora/session';

beforeAll(() => {Object.defineProperty(AppState, 'currentState', {value: 'active', configurable: true});});

const view = (phase: string) => ({phase, busy: false, problem: null, notice: null, identity: null, serverLabel: '', enrollmentsCount: 1, activeEnrollmentId: null, publicKey: null, pendingEnrollmentKey: null, deviceSecure: true, restoring: false});
const locked = () => Object.assign(new Error('LOCKED'), {code: 'LOCKED'});

describe('reconnect and the screen-lock prompt', () => {
  beforeEach(() => {mockRestore.mockReset(); mockRequestUnlock.mockReset(); mockKeyguardLocked.mockReset(); mockKeyguardLocked.mockResolvedValue(false);});

  it('a restore that succeeds never asks for the screen lock (keys without user-auth requirement)', async () => {
    mockRestore.mockResolvedValue(view('connected'));
    expect(await reconnect()).toBeNull();
    expect(mockRequestUnlock).not.toHaveBeenCalled();
  });
  it('asks exactly once when native reports LOCKED (an old auth-bound key), then restores', async () => {
    mockRestore.mockRejectedValueOnce(locked()).mockResolvedValueOnce(view('connected'));
    mockRequestUnlock.mockResolvedValue(true);
    expect(await reconnect()).toBeNull();
    expect(mockRequestUnlock).toHaveBeenCalledTimes(1);
    expect(mockRestore).toHaveBeenCalledTimes(2);
  });
  it('does not prompt under the keyguard: unlocking the phone is the one entry', async () => {
    mockRestore.mockRejectedValue(locked()); mockKeyguardLocked.mockResolvedValue(true);
    expect(await reconnect()).toBe('LOCKED');
    expect(mockRequestUnlock).not.toHaveBeenCalled();
  });
  it('a cancelled prompt is reported, not retried in a loop', async () => {
    mockRestore.mockRejectedValue(locked()); mockRequestUnlock.mockResolvedValue(false);
    expect(await reconnect()).toBe('UNLOCK_CANCELLED');
    expect(mockRequestUnlock).toHaveBeenCalledTimes(1);
  });
  it('the explicit «Подключиться / Разблокировать» button tries a silent restore before it prompts', async () => {
    mockRestore.mockResolvedValue(view('connected'));
    expect(await unlockAndRestore()).toBeNull();
    expect(mockRequestUnlock).not.toHaveBeenCalled();
  });
});
