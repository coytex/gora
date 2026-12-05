import {useEffect, useRef} from 'react';
import {bridge} from '../native';

/**
 * The composer's text outlives the screen (A29 п. 5): kept on this phone per conversation until it is sent, so leaving the chat and
 * coming back finds it where it was. Local only (the vault the pins use), never sent anywhere; an empty text erases the entry.
 */
export const draftKey = (chatId: string | null, subChatId: string | null) => chatId ? `ui:draft:${chatId}:${subChatId ?? ''}` : null;
export const SAVE_AFTER_MS = 700;
export type DraftIo = {read: (key: string) => Promise<string | null>; write: (key: string, body: string) => Promise<void>; erase: (key: string) => Promise<void>};
export const vaultIo: DraftIo = {
  read: async key => (await bridge.readFormDraft(key))?.body ?? null,
  write: async (key, body) => {await bridge.writeFormDraft(key, {title: '', body, fields: {}, intent: null});},
  erase: async key => {await bridge.eraseFormDraft(key);},
};
export async function loadDraft(key: string | null, io: DraftIo = vaultIo): Promise<string> {
  if (!key) return '';
  try {return (await io.read(key)) ?? '';} catch {return '';}
}
export async function saveDraft(key: string | null, text: string, io: DraftIo = vaultIo): Promise<void> {
  if (!key) return;
  try {if (text.trim()) await io.write(key, text); else await io.erase(key);} catch {/* locked or offline: the text is still in the field */}
}

/** Restores the saved text once when the conversation is ready (only into an empty field) and saves changes after a short pause. */
export function useComposerDraft(key: string | null, text: string, setText: (value: string) => void, io: DraftIo = vaultIo) {
  const restored = useRef<string | null>(null), ready = useRef<string | null>(null), latest = useRef(text); latest.current = text;
  useEffect(() => {
    if (!key || restored.current === key) return;
    restored.current = key;
    void loadDraft(key, io).then(saved => {ready.current = key; if (saved && !latest.current.trim()) setText(saved);});
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!key || ready.current !== key) return;
    const timer = setTimeout(() => void saveDraft(key, text, io), SAVE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [key, text]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving within the pause must not lose the last change: an already sent (now empty) text would come back from the old draft.
  useEffect(() => () => {if (key && ready.current === key) void saveDraft(key, latest.current, io);}, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
