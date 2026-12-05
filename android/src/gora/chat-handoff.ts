import {useEffect, useState} from 'react';

/**
 * A page of the project (a file, a diff, the changes) hands a line to the project's chat: «Попросить агента» puts `@путь/файла ` into the
 * composer (nothing is sent), «Ревью изменений агентом» sends `/review`, «Попросить агента решить» sends the conflict message. The chat
 * takes it once, when it can write. One slot per chat; a newer line replaces an older one that was not taken.
 */
/** `picked`: files already picked natively (the preview «Снимок»); the composer attaches them like a gallery pick. */
export type ChatHandoff = {text: string; /** true: send it; false: only put it into the composer */ send: boolean; at: number; picked?: HandoffFile[]};
export type HandoffFile = {id: string; name: string; size: number | null; mime: string};
const slots = new Map<string, ChatHandoff>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(listener => listener());

export function setChatHandoff(chatId: string, handoff: {text: string; send?: boolean; picked?: HandoffFile[]}) {
  slots.set(chatId, {text: handoff.text, send: !!handoff.send, at: Date.now(), picked: handoff.picked});
  changed();
}
export const peekChatHandoff = (chatId: string | null | undefined): ChatHandoff | null => (chatId ? slots.get(chatId) ?? null : null);
export function takeChatHandoff(chatId: string): ChatHandoff | null {
  const found = slots.get(chatId) ?? null;
  if (found) {slots.delete(chatId); changed();}
  return found;
}
export const resetChatHandoffs = () => {slots.clear(); changed();};

/** The waiting line of a chat (re-read when someone hands a new one over). */
export function useChatHandoff(chatId: string | null | undefined): ChatHandoff | null {
  const [value, setValue] = useState(() => peekChatHandoff(chatId));
  useEffect(() => {
    const listener = () => setValue(peekChatHandoff(chatId));
    listeners.add(listener); listener();
    return () => {listeners.delete(listener);};
  }, [chatId]);
  return value;
}

/** What goes into the composer for a file: its project path as a mention and a space, the cursor after it. */
export const fileMention = (relativePath: string) => `@${relativePath} `;
/** Text added to what the person already typed (a new line between, never a lost draft). */
export const withHandoff = (draft: string, text: string) => draft.trim() ? `${draft.replace(/\s+$/u, '')}\n${text}` : text;
