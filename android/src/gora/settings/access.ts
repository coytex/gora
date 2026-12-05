import {accessState, levelOf, type AccessState, type DeviceArea} from '../device-access';

/**
 * What a settings row needs from the phone's role (area spec C §0.6). `phone` rows (voice, notifications, theme, the update of the app)
 * work on the phone alone and are open to every role; `core` is the server's own always-open area. A row without the right is hidden,
 * never shown grey; a group is hidden only when none of its rows is left (§0.3).
 */
export type Need = {area: DeviceArea | 'core' | 'phone'; level?: 'read' | 'write'; owner?: boolean};
export const PHONE: Need = {area: 'phone'};
export const CORE: Need = {area: 'core'};
export const read = (area: DeviceArea): Need => ({area, level: 'read'});
export const write = (area: DeviceArea): Need => ({area, level: 'write'});

/** Until the server says otherwise the phone is an owner (nothing is refused before it is). */
export const isOwner = (access: AccessState = accessState()) => (access.role?.preset ?? 'owner') === 'owner';

export function allowed(need: Need | null | undefined, access: AccessState = accessState()): boolean {
  if (!need || need.area === 'phone' || need.area === 'core') return need?.owner ? isOwner(access) : true;
  if (need.owner && !isOwner(access)) return false;
  const level = levelOf(need.area, access);
  return (need.level ?? 'read') === 'write' ? level === 'full' : level !== 'none';
}
/** Reading is open but writing is not: the page opens, its changing controls go, one line says why (§0.3). */
export const readOnly = (area: DeviceArea, access: AccessState = accessState()) => levelOf(area, access) === 'read';
export const READ_ONLY_NOTE = 'Только просмотр: менять может роль с правом «Настройки»';
