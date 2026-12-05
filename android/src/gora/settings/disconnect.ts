import {bridge, errorCode} from '../../native';
import {disconnectDevice, sessionNow} from '../session';

/**
 * «Отключить этот телефон» (the one place of the app): the server forgets this device and the phone erases its keys. When the server
 * refuses (this phone is not an owner, or it was already revoked) or cannot be reached, the phone still erases its own copy and says that
 * the server was not told: the owner can revoke it in «Устройства». A real failure of the phone itself (no unlock) stays an error.
 */
export const LOCAL_ONLY_CODES = ['DEVICE_ROLE_FORBIDDEN', 'FORBIDDEN', 'UNAUTHORIZED', 'NETWORK_UNCERTAIN', 'STREAM_CLOSED', 'TUNNEL_CLOSED'];
export const SERVER_NOT_TOLD = 'Телефон отключён на этом устройстве; на сервере его можно отозвать в Устройствах';
export type DisconnectResult = {ok: true; serverKnows: boolean} | {ok: false; code: string};

/** `disconnect` already forgets the screens this phone remembers (the first thing `disconnectDevice` does), so the local fallback needs no more than the erase. */
export type DisconnectDeps = {disconnect: () => Promise<string | null>; activeId: () => string | null; erase: (id: string) => Promise<unknown>};
const live: DisconnectDeps = {disconnect: disconnectDevice, activeId: () => sessionNow().activeEnrollmentId, erase: id => bridge.removeEnrollment(id)};

export async function disconnectThisPhone(deps: DisconnectDeps = live): Promise<DisconnectResult> {
  const code = await deps.disconnect();
  if (!code) return {ok: true, serverKnows: true};
  if (!LOCAL_ONLY_CODES.includes(code)) return {ok: false, code};
  const id = deps.activeId();
  if (!id) return {ok: false, code};
  try {await deps.erase(id); return {ok: true, serverKnows: false};}
  catch (failure) {return {ok: false, code: errorCode(failure)};}
}
