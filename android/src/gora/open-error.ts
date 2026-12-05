import {errorText} from '../native';

/**
 * What the screen of a conversation that did not open says (and what «Повторить» will do). Nothing retries by itself here, so the offline texts
 * must not promise «повторяем»: the person reads what happened and taps the button.
 */
export function openErrorText(code: string): string {
  if (code === 'NETWORK_UNCERTAIN' || code === 'STREAM_CLOSED' || code === 'TUNNEL_CLOSED') return 'Не удалось связаться с сервером. Проверьте интернет и нажмите «Повторить».';
  if (code === 'BUSY') return 'Телефон ещё занят предыдущей операцией. Подождите немного и нажмите «Повторить».';
  if (isLockedOpen(code)) return code === 'UNLOCK_CANCELLED' ? 'Разблокировка отменена. Нажмите «Повторить» и подтвердите, что это вы.' : 'Gora заблокирована. Разблокируйте телефон и нажмите «Повторить».';
  return errorText(code);
}
/** A conversation that did not open because the phone is locked (or the unlock was cancelled): the screen says «Нужна разблокировка», not «нет связи». */
export const isLockedOpen = (code: string | null | undefined): boolean => code === 'LOCKED' || code === 'UNLOCK_CANCELLED';
export const LOCKED_OPEN_TITLE = 'Нужна разблокировка';
/** The sub-chat of a conversation was deleted (history delete, another device) and no other one is known: an explicit state with a way back, never a silent close. */
export const GONE_OPEN_TITLE = 'Беседа удалена';
export const GONE_OPEN_TEXT = 'Её удалили на сервере или с другого устройства. Вернитесь назад и откройте беседу заново.';
/** The line under the skeleton once opening takes longer than usual (SLOW_OPEN_MS, 8 s). */
export const SLOW_OPEN_TEXT = 'Всё ещё открываем… Проверьте связь — можно подождать или нажать «Повторить».';
/** Reasons the composer is off for good (until the person picks another model): worth a line with the way out, unlike a model list that is still loading. */
export const PERMANENT_UNAVAILABLE = ['PROVIDERS_FAILED', 'WORKSPACE_PROVIDER_UNSUPPORTED', 'COMPATIBLE_DURABLE_UNAVAILABLE'];
