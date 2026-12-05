import {useCallback, useEffect, useRef, useState} from 'react';
import {AppState} from 'react-native';
import {bridge} from '../native';

/**
 * Area D ОП-9 «черновики и ввод без связи». Everything the owner types into a form or an editor (a note, a contact, a reminder, an event,
 * a fact, a text file) is written to a draft on the device 500 ms after the last keystroke and erased only after the server took it, so
 * closing the page, leaving the app or the process dying without a link loses nothing. A draft never sends itself (one model of saving:
 * the explicit one; an open note or file keeps its own autosave). The next time the same thing is opened the form already holds the
 * text and a line says «Не отправлено: Отправить / Удалить». The store is the native encrypted form-draft vault (noBackup, bound to the
 * server and profile of this phone), keys are `draft:<kind>:<id>`; a new object has one slot per kind, `draft:<kind>:new`.
 */
export type DraftValues = {title: string; body: string; fields: Record<string, string>};
export type Draft = DraftValues & {savedAt: number};
export const DRAFT_DELAY = 500;
export const draftKey = (kind: string, id?: string | null) => `draft:${kind}:${id || 'new'}`;
export const emptyValues = (): DraftValues => ({title: '', body: '', fields: {}});
/** Form fields as draft values: every value is text (numbers and flags are written as text by the form). */
export const fieldsDraft = (fields: Record<string, string>): DraftValues => ({title: '', body: '', fields});
export const isBlank = (values: DraftValues) => !values.title.trim() && !values.body.trim() && Object.values(values.fields).every(value => !value.trim());
const same = (a: DraftValues, b: DraftValues) => a.title === b.title && a.body === b.body && JSON.stringify(Object.entries(a.fields).sort()) === JSON.stringify(Object.entries(b.fields).sort());

/** The saved draft, or null (none, empty, locked, no session: a draft never breaks the page that asks for it). */
export async function readDraft(key: string): Promise<Draft | null> {
  try {
    const stored = await bridge.readFormDraft(key);
    if (!stored) return null;
    const values: DraftValues = {title: stored.title ?? '', body: stored.body ?? '', fields: stored.fields ?? {}};
    if (isBlank(values)) return null;
    const at = Number(stored.intent);
    return {...values, savedAt: Number.isFinite(at) && at > 0 ? at : 0};
  } catch {return null;}
}
/** True when the vault took the text. A locked vault or a text that is too big answers false: the page still works, but nothing may claim the text is kept. */
export async function writeDraft(key: string, values: DraftValues): Promise<boolean> {
  try {await bridge.writeFormDraft(key, {title: values.title, body: values.body, fields: values.fields, intent: String(Date.now())}); return true;} catch {return false;}
}
export async function eraseDraft(key: string): Promise<boolean> {
  try {await bridge.eraseFormDraft(key); return true;} catch {return false;}
}

/**
 * Keeps one form's values as a draft. `baseline` is what the form held when it opened (an empty form, or the saved entity): equal to it
 * the draft is erased. When it opens and a draft exists, `onRestore` puts the text back and `unsent` is true until `clear()` (the
 * server took it) or `discard()` ({@link onDiscard} puts the baseline back). `active` false (a closed sheet) pauses everything.
 */
export function useDraft({key, active = true, values, baseline, onRestore, onDiscard}: {key: string | null; active?: boolean; values: DraftValues; baseline: DraftValues; onRestore: (draft: Draft) => void; onDiscard?: () => void}) {
  const [unsent, setUnsent] = useState<Draft | null>(null), [loaded, setLoaded] = useState(false);
  const latest = useRef({key, values, baseline}); latest.current = {key, values, baseline};
  const touched = useRef(false), pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restore = useRef(onRestore), discardRef = useRef(onDiscard); restore.current = onRestore; discardRef.current = onDiscard;
  useEffect(() => {
    touched.current = false; setUnsent(null); setLoaded(false);
    if (!active || !key) return;
    let live = true;
    void readDraft(key).then(draft => {
      if (!live) return;
      if (draft && !same(draft, latest.current.baseline)) {setUnsent(draft); restore.current(draft);}
      setLoaded(true);
    });
    return () => {live = false;};
  }, [key, active]);
  const flush = useCallback(() => {
    if (pending.current) {clearTimeout(pending.current); pending.current = null;}
    const {key: at, values: now, baseline: base} = latest.current;
    if (!at) return;
    void (same(now, base) || isBlank(now) ? eraseDraft(at) : writeDraft(at, now));
  }, []);
  const signature = JSON.stringify([values.title, values.body, Object.entries(values.fields).sort()]);
  useEffect(() => {
    if (!active || !key || !loaded) return;
    const equal = same(latest.current.values, latest.current.baseline);
    if (equal && !touched.current) return;
    if (!equal) touched.current = true;
    if (pending.current) clearTimeout(pending.current);
    pending.current = setTimeout(flush, DRAFT_DELAY);
    return () => {if (pending.current) {clearTimeout(pending.current); pending.current = null;}};
  }, [signature, active, key, loaded, flush]);
  // The app going to the background (or the screen closing) writes what waits at once.
  useEffect(() => {
    if (!active || !key) return;
    const sub = AppState.addEventListener('change', state => {if (state !== 'active' && pending.current) flush();});
    return () => {sub.remove(); if (pending.current) flush();};
  }, [active, key, flush]);
  const clear = useCallback(() => {
    if (pending.current) {clearTimeout(pending.current); pending.current = null;}
    touched.current = false; setUnsent(null);
    if (latest.current.key) void eraseDraft(latest.current.key);
  }, []);
  const discard = useCallback(() => {clear(); discardRef.current?.();}, [clear]);
  return {unsent, clear, discard};
}

/** The unsent new object of a kind (for the top of its list): the slot `draft:<kind>:new`, re-read whenever `reload` changes or the list shows again. */
export function useUnsentNew(kind: string, active: boolean) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const read = useCallback(() => {void readDraft(draftKey(kind)).then(setDraft);}, [kind]);
  useEffect(() => {if (active) read();}, [active, read]);
  const discard = useCallback(() => {setDraft(null); void eraseDraft(draftKey(kind));}, [kind]);
  return {draft, discard, reload: read};
}
