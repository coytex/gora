import type {ChatView} from './contracts';
import {vaultIo, type DraftIo} from './composer-drafts';

/**
 * The follow-ups a person wrote while the agent was still answering («В очереди · отправится после ответа») outlive the screen AND the process
 * (B-10 / C-05, 2026-12-02): they are kept in the same encrypted, identity-bound private store the composer drafts use (`ui:queue:<chat>:<sub-chat>`),
 * and an item leaves it only when the owner accepted its turn (or the text went back to the composer).
 * Pure helpers over a `DraftIo`, so tests run them without a phone.
 */
export type QueuedItem = {text: string; at: number};
export const queueKey = (chatId: string | null | undefined, subChatId: string | null | undefined): string | null => chatId ? `ui:queue:${chatId}:${subChatId ?? ''}` : null;
const LIMIT = 200_000;   // the private store takes 256 KiB of text per entry

export function encodeQueue(items: QueuedItem[]): string {
  const kept: QueuedItem[] = [];
  let size = 24;
  // The newest items win when the queue would not fit (never the case in practice: a queue holds a few messages).
  for (const item of [...items].reverse()) {size += item.text.length * 2 + 40; if (size > LIMIT) break; kept.unshift(item);}
  return JSON.stringify({v: 1, items: kept});
}
export function decodeQueue(body: string | null | undefined): QueuedItem[] {
  if (!body) return [];
  try {
    const data = JSON.parse(body) as {items?: unknown};
    if (!Array.isArray(data.items)) return [];
    return data.items.flatMap(item => {
      const o = item as {text?: unknown; at?: unknown};
      return typeof o?.text === 'string' && o.text.trim() ? [{text: o.text, at: typeof o.at === 'number' ? o.at : 0}] : [];
    });
  } catch {return [];}
}
export async function loadQueue(key: string | null, io: DraftIo = vaultIo): Promise<QueuedItem[]> {
  if (!key) return [];
  try {return decodeQueue(await io.read(key));} catch {return [];}
}
/** An empty queue erases the entry. A locked or offline store keeps the in-memory queue (the next change saves again). */
export async function saveQueue(key: string | null, items: QueuedItem[], io: DraftIo = vaultIo): Promise<void> {
  if (!key) return;
  try {if (items.length) await io.write(key, encodeQueue(items)); else await io.erase(key);} catch {/* locked: still in memory */}
}

const sameText = (a: string, b: string) => a.trim() === b.trim();
const stampOf = (value: string | undefined): number => {
  if (!value) return 0;
  const n = Number(value);
  if (Number.isFinite(n) && n > 1e11) return n;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
/**
 * A restored item whose turn the owner already took (the process died right after it was sent, before the queue was updated): it is the pending
 * message of the native turn, or a user message of the transcript written at or after the item was queued. Such an item is dropped, not sent twice.
 */
export function alreadySent(item: QueuedItem, view: Pick<ChatView, 'history' | 'pendingMessage'> | null): boolean {
  if (!view) return false;
  if (view.pendingMessage && sameText(view.pendingMessage.text, item.text)) return true;
  return view.history.some(message => message.role === 'user' && sameText(message.text, item.text) && (!item.at || stampOf(message.at) >= item.at - 2000));
}
/** The persisted queue as it should come back for [view]: items the owner already took are dropped. */
export const restorable = (items: QueuedItem[], view: Pick<ChatView, 'history' | 'pendingMessage'> | null): QueuedItem[] => items.filter(item => !alreadySent(item, view));
