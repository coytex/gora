import {errorCode, failureText} from '../native';
import {OFFLINE_CODES} from './contracts/errors';
import {roleForbidden} from './device-access';
import {ROLE_WRITE_DENIED} from '../components/NoAccess';

/** What a write that did not go through says (A area §0.2): offline, a role that may not write, or the error in words. */
export const OFFLINE_WRITE = 'Нет связи. Попробуйте, когда связь вернётся';
export function writeFailureText(error: unknown): string {
  if (roleForbidden(error)) return ROLE_WRITE_DENIED;
  if (OFFLINE_CODES.includes(errorCode(error))) return OFFLINE_WRITE;
  return failureText(error);
}
