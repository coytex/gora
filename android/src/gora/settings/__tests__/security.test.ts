import {LOCKED_REVOKE_LATER, LOCKED_UNSUPPORTED, LOCKED_WAITS, LOCKED_WORKS, MAC_NOTHING_TO_STOP, MAC_OFFLINE_STOP, lockedState, macRowLine, resultWord, stopReason, stopToast} from '../security';

const status = (extra: Record<string, unknown> = {}) => ({supported: true, enabled: true, provisioned: true, stale: false, available: true, ...extra}) as never;

describe('C49 «Ассистент без разблокировки»', () => {
  it('unknown until the setting is read', () => {
    expect(lockedState({status: null, onlyUnlocked: null, offline: false})).toEqual({on: false, state: null, known: false});
  });
  it('on with a key is «Работает»; on without a key or with a stale one waits for the next sign-in', () => {
    expect(lockedState({status: status(), onlyUnlocked: false, offline: false})).toEqual({on: true, state: LOCKED_WORKS, known: true});
    expect(lockedState({status: status({provisioned: false}), onlyUnlocked: false, offline: false}).state).toBe(LOCKED_WAITS);
    expect(lockedState({status: status({stale: true}), onlyUnlocked: false, offline: false}).state).toBe(LOCKED_WAITS);
    expect(lockedState({status: null, onlyUnlocked: false, offline: false}).state).toBe(LOCKED_WAITS);
  });
  it('a server that cannot issue it says so; off says nothing, offline promises the revoke for later', () => {
    expect(lockedState({status: status({supported: false}), onlyUnlocked: false, offline: false}).state).toBe(LOCKED_UNSUPPORTED);
    expect(lockedState({status: status(), onlyUnlocked: true, offline: false})).toEqual({on: false, state: null, known: true});
    expect(lockedState({status: status(), onlyUnlocked: true, offline: true}).state).toBe(LOCKED_REVOKE_LATER);
  });
});

describe('C49 the line of «Доступ ИИ к Mac»', () => {
  const at = new Date(2026, 10, 20, 18, 40).getTime();
  const NOW = new Date(2026, 10, 20, 12, 0).getTime();
  const dev = (extra: Record<string, unknown>) => ({deviceId: 'm', connected: true, mode: 'standing', scopes: [], deadlineAt: at, vaultPaused: false, activeGrants: 0, grants: [], ...extra});
  it('until what time, connected, not connected, switched off', () => {
    expect(macRowLine({status: {available: true, connected: true, devices: [dev({}) as never]}, failed: false, offline: false}, NOW)).toBe('Mac подключён до 18:40');
    expect(macRowLine({status: {available: true, connected: true, devices: [dev({mode: 'on-request', deadlineAt: null}) as never]}, failed: false, offline: false}, NOW)).toBe('Mac подключён');
    expect(macRowLine({status: {available: true, connected: false, devices: []}, failed: false, offline: false}, NOW)).toBe('Mac не подключён');
    expect(macRowLine({status: {available: false, connected: false}, failed: false, offline: false}, NOW)).toBe('Доступ выключен');
  });
  it('loading, no link, a failure', () => {
    expect(macRowLine({status: null, failed: false, offline: false})).toBe('…');
    expect(macRowLine({status: null, failed: false, offline: true})).toBe('Нет связи');
    expect(macRowLine({status: null, failed: true, offline: false})).toBe('Не удалось узнать');
  });
});

describe('C50 stopping', () => {
  it('the button works only when there is something to stop; the reason stands under it', () => {
    const base = {available: true, standing: false, grants: 0, devices: 0, offline: false, stopping: false};
    expect(stopReason({...base, standing: true})).toBeNull();
    expect(stopReason({...base, grants: 2})).toBeNull();
    expect(stopReason({...base, devices: 1})).toBeNull();
    expect(stopReason(base)).toBe(MAC_NOTHING_TO_STOP);
    expect(stopReason({...base, available: false, standing: true})).toBe(MAC_NOTHING_TO_STOP);
    expect(stopReason({...base, standing: true, offline: true})).toBe(MAC_OFFLINE_STOP);
  });
  it('the toast: the spec sentence when something was stopped, the honest one when not; the words of a result', () => {
    expect(stopToast({available: true, devices: 1}, 'x')).toBe('ИИ на Mac остановлен. Включить можно только на Mac');
    expect(stopToast({available: true, devices: 0}, 'Mac не подключён — останавливать нечего.')).toBe('Mac не подключён — останавливать нечего.');
    expect([resultWord('success'), resultWord('rejected'), resultWord('denied'), resultWord('error'), resultWord('weird')]).toEqual(['Выполнено', 'Отказано', 'Отказано', 'Ошибка', 'Неизвестно']);
  });
});
