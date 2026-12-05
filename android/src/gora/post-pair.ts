import {bridge} from '../native';

/**
 * D41 item 8: right after the first successful pairing a sheet explains why notifications matter («Чтобы ответы агентов приходили, когда
 * Gora закрыта») and offers «Настроить уведомления» or «Позже». It appears once per phone: the pairing screen only says «just paired»
 * (memory), the tabs read it once and the vault remembers that the sheet was shown. A reminder stays as a line in the notification settings.
 */
let fresh = false;
export const markJustPaired = () => {fresh = true;};
/** True once after a pairing (and false afterwards), so a cold start never shows it. */
export const takeJustPaired = (): boolean => {const value = fresh; fresh = false; return value;};
const KEY = 'ui:post-pair-sheet:v1';
export async function postPairShown(): Promise<boolean> {
  try {return !!(await bridge.readFormDraft(KEY));} catch {return false;}
}
export async function markPostPairShown(): Promise<void> {
  try {await bridge.writeFormDraft(KEY, {title: '', body: 'shown', fields: {}, intent: null});} catch {/* shown again at worst: never blocks */}
}
