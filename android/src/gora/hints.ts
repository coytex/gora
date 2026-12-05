import {useCallback, useRef} from 'react';
import {vaultIo, type DraftIo} from './composer-drafts';

/**
 * One-time hints of the composer (A29): shown the first time they matter and never again on this phone. «mic»: the first tap on the
 * microphone («Удерживайте, чтобы говорить и отправить»); «urgent»: the agent works and the field has text («Удерживайте, чтобы
 * отправить срочно»). Kept in the local vault the drafts use; a locked vault only means the hint may show once more.
 */
export type HintId = 'mic' | 'urgent' | 'mode';
export const HINT_TEXT: Record<HintId, string> = {
  mic: 'Удерживайте, чтобы говорить и отправить',
  urgent: 'Удерживайте «Отправить», чтобы отправить срочно',
  mode: 'Режим можно менять и командами /plan и /agent',
};
const key = (id: HintId) => `ui:hint:${id}`;
const shown = new Set<HintId>();
export const resetHints = () => shown.clear();

/** Whether the hint was shown before (this run or an earlier one). */
export async function hintSeen(id: HintId, io: DraftIo = vaultIo): Promise<boolean> {
  if (shown.has(id)) return true;
  try {return (await io.read(key(id))) !== null;} catch {return false;}
}
export async function markHint(id: HintId, io: DraftIo = vaultIo): Promise<void> {
  shown.add(id);
  try {await io.write(key(id), '1');} catch {/* locked: it may show again next time */}
}
/** Runs `show(text)` once for this hint, ever; further calls do nothing. */
export async function showOnce(id: HintId, show: (text: string) => void, io: DraftIo = vaultIo): Promise<boolean> {
  if (await hintSeen(id, io)) return false;
  show(HINT_TEXT[id]);
  await markHint(id, io);
  return true;
}
export function useOneTimeHint(show: (text: string) => void) {
  const busy = useRef(new Set<HintId>()), showRef = useRef(show); showRef.current = show;
  return useCallback((id: HintId) => {
    if (busy.current.has(id)) return;
    busy.current.add(id);
    void showOnce(id, text => showRef.current(text)).finally(() => busy.current.delete(id));
  }, []);
}
