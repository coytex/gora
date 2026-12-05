import {OFFLINE_TEXT} from './errors-ru';

export {OFFLINE_TEXT};
/** 2 s, 4 s, 8 s, 15 s, then every 30 s: how long the lock/reconnect screen and a detached chat wait between quiet retries. */
export const RETRY_DELAYS = [2000, 4000, 8000, 15000, 30000];
export const retryDelay = (attempt: number) => RETRY_DELAYS[Math.max(0, Math.min(attempt, RETRY_DELAYS.length - 1))];
/**
 * Codes that mean «the network (or the server behind it) is not there yet»: retried by the app itself, never a reason for the PIN
 * prompt, a lock or «Подключить заново». CONNECTION_KEY_OR_STORAGE_FAILED is deliberately not here: that one is a real key problem.
 */
const QUIET = new Set(['NETWORK_UNCERTAIN', 'STREAM_CLOSED', 'TUNNEL_CLOSED', 'BUSY']);
/** After this many failed quiet attempts (about a minute with [RETRY_DELAYS]) the lock screen also offers «Подключить заново»: the fault may be permanent. */
export const QUIET_TRIES_BEFORE_REPAIR = 5;
export const quietRetriesExhausted = (tries: number): boolean => tries >= QUIET_TRIES_BEFORE_REPAIR;
export const retriesQuietly = (code: string | null | undefined): boolean => !!code && QUIET.has(code);
/** Offline in the sense of the banners (a closed stream counts, BUSY does not). */
export const isOfflineProblem = (code: string | null | undefined): boolean => !!code && code !== 'BUSY' && QUIET.has(code);
