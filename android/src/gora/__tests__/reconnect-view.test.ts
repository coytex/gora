import {AUTO_LOCK_MS, BUTTONS, RETRY_VISIBLE_MS, REVOKED_CODE, reconnectCopy, reconnectKind, retryVisible, shouldAutoLock} from '../reconnect-view';
import {QUIET_TRIES_BEFORE_REPAIR} from '../reconnect';

const base = {working: false, problem: null as string | null, lockedByUs: false, tries: 0};
const say = (code: string) => `текст:${code}`;

describe('D42/D43 the branch of the screen', () => {
  it('connecting by itself shows no buttons', () => {
    const kind = reconnectKind({...base, working: true, problem: 'NETWORK_UNCERTAIN'});
    expect(kind).toBe('working');
    const copy = reconnectCopy(kind, base, say);
    expect(copy).toMatchObject({title: 'Подключаемся к Gora', text: 'Защищённый туннель к вашему серверу…', primary: null, secondary: null, forget: false});
  });
  it('the splash keeps «Повторить сейчас» within 3 s of showing, and at once during an outage (D3)', () => {
    expect(RETRY_VISIBLE_MS).toBeLessThanOrEqual(3000);
    expect(retryVisible(0, 0)).toBe(false);                       // a fresh connect: a moment without buttons
    expect(retryVisible(RETRY_VISIBLE_MS - 1, 0)).toBe(false);
    expect(retryVisible(RETRY_VISIBLE_MS, 0)).toBe(true);         // still connecting after 3 s
    expect(retryVisible(0, 1)).toBe(true);                        // an attempt already failed: the outage loop, never behind the spinner
    const hidden = reconnectCopy('working', {...base, retryVisible: false}, say);
    expect(hidden).toMatchObject({title: 'Подключаемся к Gora', primary: null, secondary: null});
    const shown = reconnectCopy('working', {...base, tries: 1, retryVisible: true}, say);
    expect(shown).toMatchObject({title: 'Подключаемся к Gora', secondary: 'retry'});
    expect(BUTTONS.retry).toBe('Повторить сейчас');
  });
  it('no link is retried quietly; after about a minute «Подключить заново» appears with the note', () => {
    expect(reconnectKind({...base, problem: 'NETWORK_UNCERTAIN'})).toBe('offline');
    expect(reconnectKind({...base, problem: 'TUNNEL_CLOSED'})).toBe('offline');
    const calm = reconnectCopy('offline', {problem: 'NETWORK_UNCERTAIN', tries: 1}, say);
    expect(calm).toMatchObject({title: 'Нет связи', secondary: null, note: null});
    const stuck = reconnectCopy('offline', {problem: 'NETWORK_UNCERTAIN', tries: QUIET_TRIES_BEFORE_REPAIR}, say);
    expect(stuck).toMatchObject({secondary: 'pair', note: 'Не получается больше минуты.'});
  });
  it('a locked Gora says «Gora заблокирована» with one button; a cold start asks «Нет подключения» with two', () => {
    expect(reconnectKind({...base, lockedByUs: true})).toBe('lock');
    expect(reconnectKind({...base, lockedByUs: true, problem: 'UNLOCK_CANCELLED'})).toBe('lock');
    expect(reconnectCopy('lock', base, say)).toMatchObject({title: 'Gora заблокирована', text: 'Подтвердите, что это вы.', primary: 'unlock', secondary: null});
    expect(reconnectKind({...base, problem: 'LOCKED'})).toBe('confirm');
    expect(reconnectCopy('confirm', base, say)).toMatchObject({title: 'Нет подключения', text: 'Подтвердите, что это вы, чтобы открыть Gora.', primary: 'unlock', secondary: 'pair'});
    expect(BUTTONS.unlock).toBe('Подключиться'); expect(BUTTONS.unlockLock).toBe('Разблокировать');
  });
  it('a key that no longer opens after the screen lock changed offers only «Подключить заново»', () => {
    expect(reconnectKind({...base, lockedByUs: true, problem: 'CONNECTION_KEY_OR_STORAGE_FAILED'})).toBe('keystore');
    expect(reconnectCopy('keystore', base, say)).toMatchObject({text: 'Ключ телефона недоступен после смены блокировки экрана.', primary: 'pair', secondary: null});
    // outside a lock it is an ordinary fault with its own text
    expect(reconnectKind({...base, problem: 'CONNECTION_KEY_OR_STORAGE_FAILED'})).toBe('other');
  });
  it('a removed phone has no «Подключиться»: «Подключить заново» and the word «Забыть это подключение»', () => {
    expect(reconnectKind({...base, problem: REVOKED_CODE})).toBe('revoked');
    expect(reconnectKind({...base, lockedByUs: true, problem: REVOKED_CODE})).toBe('revoked');
    expect(reconnectCopy('revoked', {...base, problem: REVOKED_CODE}, say)).toMatchObject({title: 'Телефон отключён', text: `текст:${REVOKED_CODE}`, primary: 'pair', secondary: null, forget: true});
  });
  it('any other fault shows its Russian text and the confirm buttons', () => {
    expect(reconnectKind({...base, problem: 'SERVER_PROFILE_MISMATCH'})).toBe('other');
    expect(reconnectCopy('other', {...base, problem: 'SERVER_PROFILE_MISMATCH'}, say)).toMatchObject({title: 'Нет подключения', text: 'текст:SERVER_PROFILE_MISMATCH', primary: 'unlock', secondary: 'pair'});
  });
});

describe('D43 the five minutes', () => {
  it('locks only after five minutes in the background', () => {
    expect(shouldAutoLock(null, 1e12)).toBe(false);
    expect(shouldAutoLock(1000, 1000 + AUTO_LOCK_MS - 1)).toBe(false);
    expect(shouldAutoLock(1000, 1000 + AUTO_LOCK_MS)).toBe(true);
  });
});
