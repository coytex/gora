import {useCallback, useEffect, useState} from 'react';
import {draftKey, eraseDraft, readDraft, writeDraft} from './drafts';
import {notifications} from './device';

/**
 * A new reminder made while the server could not be reached is not lost and not pretended to be saved (area D ОП-9, D05): it is kept on the
 * phone as «Не синхронизировано», its local notification is set at once (native `addLocal`), and it goes to the server when the link is
 * back or by «Отправить». The list lives in one draft slot (`draft:reminder-unsynced:list`, encrypted like every draft).
 */
export const UNSYNCED_NOT_KEPT = 'UNSYNCED_NOT_KEPT';
export type UnsyncedReminder = {localId: string; title: string; notes: string; dueAt: number; recurrence: string};
const KEY = draftKey('reminder-unsynced', 'list');
const clean = (value: unknown): UnsyncedReminder[] => Array.isArray(value)
  ? value.filter((item): item is UnsyncedReminder => !!item && typeof item.localId === 'string' && typeof item.title === 'string' && typeof item.dueAt === 'number').map(item => ({localId: item.localId, title: item.title, notes: typeof item.notes === 'string' ? item.notes : '', dueAt: item.dueAt, recurrence: typeof item.recurrence === 'string' ? item.recurrence : 'none'}))
  : [];
const changeListeners = new Set<() => void>();
const changed = () => changeListeners.forEach(listener => listener());

export const unsynced = {
  async list(): Promise<UnsyncedReminder[]> {
    const draft = await readDraft(KEY);
    if (!draft) return [];
    try {return clean(JSON.parse(draft.body));} catch {return [];}
  },
  /** False when the phone could not keep the list (locked vault, too big): the caller must not say «Сохранено на телефоне». */
  async save(items: UnsyncedReminder[]): Promise<boolean> {
    const ok = !items.length ? await eraseDraft(KEY) : await writeDraft(KEY, {title: '', body: JSON.stringify(items), fields: {}});
    changed();
    return ok;
  },
  async add(input: Omit<UnsyncedReminder, 'localId'>): Promise<UnsyncedReminder> {
    const item: UnsyncedReminder = {...input, localId: 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)};
    if (!(await unsynced.save([...(await unsynced.list()), item]))) throw new Error(UNSYNCED_NOT_KEPT);
    await notifications.addLocal({id: item.localId, title: item.title, notes: item.notes, at: item.dueAt});
    return item;
  },
  async remove(localId: string): Promise<void> {
    await unsynced.save((await unsynced.list()).filter(item => item.localId !== localId));
    await notifications.removeLocal(localId);
  },
  /**
   * Sends every waiting reminder through `create`; the ones the server took leave the list, the others stay for the next try. Single-flight: a second
   * call (the effect on a returning link, «Отправить») gets the run that is already going, so a reminder is never created twice.
   */
  flush(create: (item: UnsyncedReminder) => Promise<unknown>): Promise<{sent: number; left: number}> {
    if (flushing) return flushing;
    flushing = (async () => {
      let sent = 0;
      const tried = new Set<string>();
      for (;;) {
        // The list is read again for every item: one that went out (or was deleted) meanwhile is not sent.
        const item = (await unsynced.list()).find(candidate => !tried.has(candidate.localId));
        if (!item) break;
        tried.add(item.localId);
        try {await create(item); await unsynced.remove(item.localId); sent++;} catch {/* still no link: it stays */}
      }
      return {sent, left: (await unsynced.list()).length};
    })().finally(() => {flushing = null;});
    return flushing;
  },
};
let flushing: Promise<{sent: number; left: number}> | null = null;

/** The waiting reminders, re-read when the screen is active again or the list changes. */
export function useUnsyncedReminders(active: boolean) {
  const [items, setItems] = useState<UnsyncedReminder[]>([]);
  const read = useCallback(() => {void unsynced.list().then(setItems);}, []);
  useEffect(() => {if (active) read();}, [active, read]);
  useEffect(() => {changeListeners.add(read); return () => {changeListeners.delete(read);};}, [read]);
  return {items, reload: read};
}
