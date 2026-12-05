import React, {useCallback, useEffect, useRef, useState} from 'react';
import {registerBack} from '../../gora/back';
import {ActionSheet} from '../../components/Sheet';

/**
 * C-02 / C-03 / C-12: what «Назад» and «Взять их версию» may do to text that is not in the file yet. Shared by the note editor (.md) and
 * the text-file editor, both keep the same autosave chain (`save()` resolves when the write in flight and the next one are done).
 */
export const LEAVE_WAIT_MS = 8000;
export type EditorStatus = 'saved' | 'saving' | 'dirty' | 'conflict' | 'error' | 'readonly';
export type LeaveVerdict = 'leave' | 'save' | 'ask';

/** `leave`: nothing is at stake. `save`: wait for the write first. `ask`: a conflict can only be left by a choice. */
export function leaveVerdict(status: string, current: string, saved: string): LeaveVerdict {
  if (status === 'readonly' || current === saved) return 'leave';
  return status === 'conflict' ? 'ask' : 'save';
}
/** The text is on the phone only: leaving would drop it from the editor (it stays a draft). */
export const atStake = (status: string, current: string, saved: string): boolean => status !== 'readonly' && current !== saved;

/** «Новая заметка (моя копия).md», then «… (моя копия 2).md»: the name for the copy that keeps the user's text when theirs is taken. */
export function copyName(name: string, attempt = 0): string {
  const dot = name.lastIndexOf('.'), hasExt = dot > 0, base = hasExt ? name.slice(0, dot) : name, ext = hasExt ? name.slice(dot) : '';
  return `${base} (моя копия${attempt > 0 ? ` ${attempt + 1}` : ''})${ext}`;
}
/** Tries up to `limit` names until `create` accepts one (a clash throws); the last error is rethrown. */
export async function createCopy(name: string, create: (name: string) => Promise<unknown>, limit = 5): Promise<string> {
  let last: unknown;
  for (let attempt = 0; attempt < limit; attempt++) {
    const candidate = copyName(name, attempt);
    try {await create(candidate); return candidate;} catch (failure) {last = failure;}
  }
  throw last;
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * «Назад» of an editor. Waits (at most {@link LEAVE_WAIT_MS}) for the text to be written; if it still is not in the file
 * (error, conflict, no link) it asks «Выйти без сохранения?» instead of dropping it. A second tap while waiting asks at once.
 * The system Back and the edge swipe go through the same path while there is text at stake.
 */
export function useEditorLeave({read, save, pop, stake}: {read: () => {status: string; current: string; saved: string}; save: () => Promise<void>; pop: () => void; stake: boolean}) {
  const [ask, setAsk] = useState(false), [busy, setBusy] = useState(false);
  const waiting = useRef(false), live = useRef(true);
  useEffect(() => {live.current = true; return () => {live.current = false;};}, []);
  const leave = useCallback(async () => {
    const first = read(), verdict = leaveVerdict(first.status, first.current, first.saved);
    if (verdict === 'leave') {pop(); return;}
    if (waiting.current) {setAsk(true); return;}
    if (verdict === 'save') {
      waiting.current = true; setBusy(true);
      try {await Promise.race([save().catch(() => {}), wait(LEAVE_WAIT_MS)]);} finally {waiting.current = false; if (live.current) setBusy(false);}
      const next = read();
      if (leaveVerdict(next.status, next.current, next.saved) === 'leave') {pop(); return;}
    }
    if (live.current) setAsk(true);
  }, [read, save, pop]);
  const ref = useRef(leave); ref.current = leave;
  useEffect(() => (stake ? registerBack('segment', () => {void ref.current(); return true;}) : undefined), [stake]);
  const conflict = () => read().status === 'conflict';
  const sheet = <ActionSheet visible={ask} onClose={() => setAsk(false)} title="Выйти без сохранения?"
    subtitle={conflict() ? 'Файл изменили в другом месте, ваши правки не записаны. Выберите версию на этом экране или выйдите — черновик останется на телефоне.' : 'Правки ещё не записаны в файл. Черновик останется на телефоне и вернётся при следующем открытии.'}
    actions={[
      {label: 'Остаться', icon: 'edit', onPress: () => {}},
      ...(conflict() ? [] : [{label: 'Повторить сохранение', icon: 'refresh' as const, onPress: () => void ref.current()}]),
      {label: 'Выйти без сохранения', icon: 'close', danger: true, onPress: pop},
    ]}/>;
  return {leave, busy, sheet};
}

/** «Взять их версию» replaces the user's text, so it asks first and offers to keep that text as a copy. */
export function TakeTheirsSheet({visible, onClose, onCopyAndTake, onTake}: {visible: boolean; onClose: () => void; onCopyAndTake: () => void; onTake: () => void}) {
  return <ActionSheet visible={visible} onClose={onClose} title="Взять их версию?" subtitle="Ваши правки заменятся версией с другого устройства." actions={[
    {label: 'Сохранить мою копией и взять их', icon: 'copy', onPress: onCopyAndTake},
    {label: 'Взять их, мои правки удалить', icon: 'trash', danger: true, onPress: onTake},
  ]}/>;
}
