import {readDraft, writeDraft, eraseDraft} from './drafts';
import {useCallback, useEffect, useState} from 'react';

/**
 * D12 «Кто вы»: which member of a board is the owner. The server has no such field for a local board, so the choice is kept on the phone per
 * board (`gora/boardMe`, in the encrypted draft vault of this phone) and never sent. Until it is chosen the filter «Мои» in D10 is off
 * («Укажите себя в участниках») and «Я» is not offered first in D11.
 */
const key = (boardId: string) => `draft:boardme:${boardId}`;
const memory = new Map<string, string | null>();
export async function readBoardMe(boardId: string): Promise<string | null> {
  if (memory.has(boardId)) return memory.get(boardId) ?? null;
  const draft = await readDraft(key(boardId)), value = draft?.fields.me || null;
  memory.set(boardId, value);
  return value;
}
export async function writeBoardMe(boardId: string, memberId: string | null): Promise<void> {
  memory.set(boardId, memberId);
  if (memberId) await writeDraft(key(boardId), {title: '', body: '', fields: {me: memberId}}); else await eraseDraft(key(boardId));
}
export const resetBoardMe = () => memory.clear();
/** The chosen member id of a board (null while not chosen) and the setter. */
export function useBoardMe(boardId: string): [string | null, (memberId: string | null) => void] {
  const [me, setMe] = useState<string | null>(memory.get(boardId) ?? null);
  useEffect(() => {let live = true; void readBoardMe(boardId).then(value => {if (live) setMe(value);}); return () => {live = false;};}, [boardId]);
  const set = useCallback((memberId: string | null) => {setMe(memberId); void writeBoardMe(boardId, memberId);}, [boardId]);
  return [me, set];
}
/** Who «Мои» means: the phone's choice, else the member the server marks as the system owner, else nobody. */
export const effectiveMe = <T extends {id: string; isMe?: number | boolean}>(chosen: string | null, members: readonly T[]): string | null =>
  (chosen && members.some(member => member.id === chosen) ? chosen : members.find(member => !!member.isMe)?.id) ?? null;
