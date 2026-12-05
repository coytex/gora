import {quietRetriesExhausted, retriesQuietly, OFFLINE_TEXT} from './reconnect';

/**
 * D42 «Переподключение» and D43 «Блокировка» are one screen with different words (area D, architecture note 6). This is the whole decision
 * as a pure function of what the app knows: the branch (working, offline, locked, confirm, revoked, other) and its words. The component only draws it.
 *  - working: connecting by itself, the mark is alive; no buttons for the first 3 s, then (or at once during an outage) «Повторить сейчас».
 *  - offline: no link; quiet retries with a growing pause, «Повторить сейчас»; about a minute without success adds «Подключить заново».
 *  - lock: the owner locked Gora (button, 5 minutes in the background): «Gora заблокирована», one button «Разблокировать».
 *  - confirm: a saved connection that asks «is it you» (cold start, cancelled prompt): «Подключиться» and «Подключить заново».
 *  - revoked: the owner removed this phone: only «Подключить заново» and the word «Забыть это подключение».
 *  - keystore: the phone key no longer opens after the screen lock changed: «Подключить заново».
 *  - other: any other fault, its Russian text and the same buttons as confirm.
 */
export type ReconnectKind = 'working' | 'offline' | 'lock' | 'confirm' | 'revoked' | 'keystore' | 'other';
export const REVOKED_CODE = 'DEVICE_REVOKED_REMOVE_SSH_PUBLIC_KEY_WITH_OWNER';
const KEYSTORE = new Set(['CONNECTION_KEY_OR_STORAGE_FAILED', 'LOCAL_STORAGE_OR_LOCK_REQUIRED']);
const ASKS = new Set(['LOCKED', 'UNLOCK_CANCELLED']);

export type ReconnectInput = {working: boolean; problem: string | null; /** Gora was locked in this run (a connected session became locked) */ lockedByUs: boolean; tries: number};
export function reconnectKind({working, problem, lockedByUs, tries}: ReconnectInput): ReconnectKind {
  if (working) return 'working';
  if (problem === REVOKED_CODE) return 'revoked';
  if (retriesQuietly(problem)) return 'offline';
  if (lockedByUs && problem && KEYSTORE.has(problem)) return 'keystore';
  if (lockedByUs && (!problem || ASKS.has(problem))) return 'lock';
  if (!problem || ASKS.has(problem)) return 'confirm';
  void tries;
  return 'other';
}

export type ReconnectCopy = {title: string; text: string; /** the filled button, if any */ primary: 'unlock' | 'retry' | 'pair' | null; /** the quiet button, if any */ secondary: 'pair' | 'retry' | null; /** «Забыть это подключение» */ forget: boolean; note: string | null};
export const RECONNECT_TEXT = {
  workingTitle: 'Подключаемся к Gora', workingText: 'Защищённый туннель к вашему серверу…',
  offlineTitle: 'Нет связи', stuck: 'Не получается больше минуты.',
  lockTitle: 'Gora заблокирована', lockText: 'Подтвердите, что это вы.',
  confirmTitle: 'Нет подключения', confirmText: 'Подтвердите, что это вы, чтобы открыть Gora.',
  revokedTitle: 'Телефон отключён',
  keystoreText: 'Ключ телефона недоступен после смены блокировки экрана.',
} as const;
export const BUTTONS = {unlock: 'Подключиться', unlockLock: 'Разблокировать', retry: 'Повторить сейчас', pair: 'Подключить заново', forget: 'Забыть это подключение', other: 'Другое подключение'} as const;

/** The words of a branch; `describe(code)` is the Russian text of an error code (`errorText`). */
/** How long the splash «Подключаемся к Gora» may show without «Повторить сейчас» (D3, 2026-12-02: during an outage the splash hid the button most of the time). */
export const RETRY_VISIBLE_MS = 3000;
/** The splash waited this long, or an attempt already failed (an outage): «Повторить сейчас» belongs on it, never behind the spinner. */
export const retryVisible = (waitedMs: number, tries: number): boolean => tries > 0 || waitedMs >= RETRY_VISIBLE_MS;
export function reconnectCopy(kind: ReconnectKind, input: Pick<ReconnectInput, 'problem' | 'tries'> & {retryVisible?: boolean}, describe: (code: string) => string): ReconnectCopy {
  const none = {primary: null, secondary: null, forget: false, note: null} as const;
  switch (kind) {
    case 'working': return {...none, title: RECONNECT_TEXT.workingTitle, text: RECONNECT_TEXT.workingText, secondary: input.retryVisible ? 'retry' : null};
    case 'offline': {
      const stuck = quietRetriesExhausted(input.tries);
      return {title: RECONNECT_TEXT.offlineTitle, text: OFFLINE_TEXT, primary: null, secondary: stuck ? 'pair' : null, forget: false, note: stuck ? RECONNECT_TEXT.stuck : null};
    }
    case 'lock': return {...none, title: RECONNECT_TEXT.lockTitle, text: RECONNECT_TEXT.lockText, primary: 'unlock'};
    case 'keystore': return {...none, title: RECONNECT_TEXT.lockTitle, text: RECONNECT_TEXT.keystoreText, primary: 'pair'};
    case 'confirm': return {...none, title: RECONNECT_TEXT.confirmTitle, text: RECONNECT_TEXT.confirmText, primary: 'unlock', secondary: 'pair'};
    case 'revoked': return {...none, title: RECONNECT_TEXT.revokedTitle, text: describe(REVOKED_CODE), primary: 'pair', forget: true};
    default: return {...none, title: RECONNECT_TEXT.confirmTitle, text: input.problem ? describe(input.problem) : RECONNECT_TEXT.confirmText, primary: 'unlock', secondary: 'pair'};
  }
}

/** The five minutes after which Gora locks itself when the app was in the background (fixed, no setting). */
export const AUTO_LOCK_MS = 5 * 60 * 1000;
export const shouldAutoLock = (backgroundedAt: number | null, now: number): boolean => backgroundedAt !== null && now - backgroundedAt >= AUTO_LOCK_MS;
