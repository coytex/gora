import {NativeModules} from 'react-native';
import {chipOf, lockedAssistant, type LockedEvent} from '../src/gora/locked';

type Listener = (value: unknown) => void;
const mockListeners = new Map<string, Listener[]>();
jest.mock('react-native/Libraries/EventEmitter/NativeEventEmitter', () => ({
  __esModule: true,
  default: class {
    addListener(name: string, listener: Listener) {
      mockListeners.set(name, [...(mockListeners.get(name) ?? []), listener]);
      return {remove: () => mockListeners.set(name, (mockListeners.get(name) ?? []).filter(item => item !== listener))};
    }
  },
}));
const emit = (name: string, value: unknown) => (mockListeners.get(name) ?? []).forEach(listener => listener(value));

describe('lock-screen assistant wrapper', () => {
  const native = NativeModules as {GoraNative?: Record<string, unknown>};
  afterEach(() => {delete native.GoraNative; mockListeners.clear();});

  it('is off without the native methods and never throws on status', async () => {
    expect(await lockedAssistant.status()).toEqual({supported: null, enabled: false, provisioned: false, stale: false, available: false});
    expect(await lockedAssistant.available()).toBe(false);
    await expect(lockedAssistant.ask('напомни', false)).rejects.toMatchObject({code: 'LOCKED_UNAVAILABLE'});
  });
  it('parses the native status and asks with the voice flag', async () => {
    const lockedAsk = jest.fn(async () => 'req-1');
    native.GoraNative = {
      lockedStatus: async () => JSON.stringify({supported: true, enabled: true, provisioned: true, stale: false, available: true}),
      lockedAsk, lockedClose: jest.fn(async () => undefined),
    };
    expect(await lockedAssistant.available()).toBe(true);
    expect(await lockedAssistant.ask('что у меня сегодня', true)).toBe('req-1');
    expect(lockedAsk).toHaveBeenCalledWith('что у меня сегодня', true);
  });
  it('treats a broken status as off', async () => {
    native.GoraNative = {lockedStatus: async () => 'not json'};
    expect((await lockedAssistant.status()).available).toBe(false);
  });
  it('delivers lockedRun events and maps cards to chips', () => {
    native.GoraNative = {lockedStatus: async () => '{}'};
    const seen: LockedEvent[] = [];
    const stop = lockedAssistant.onEvent(event => seen.push(event));
    emit('lockedRun', JSON.stringify({key: 'req-1', state: 'card', chip: {id: 'c1', state: 'ok', text: 'Будильник на 7:00'}}));
    emit('lockedRun', 'garbage{');
    stop();
    emit('lockedRun', JSON.stringify({key: 'req-1', state: 'done', text: 'x'}));
    expect(seen).toHaveLength(1);
    expect(chipOf(seen[0])).toEqual({id: 'c1', state: 'ok', text: 'Будильник на 7:00', card: undefined});
    expect(chipOf({key: 'k', state: 'text', text: 'a'})).toBeNull();
  });
});
