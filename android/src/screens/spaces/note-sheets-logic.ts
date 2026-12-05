import type {PageComment, PageHistory} from '../../gora/contracts';
import {fileSize, plural, shortDate} from '../../format';
import {toMs} from './model';

/** D39: pure helpers of the note's sheets (versions, comments). */
export type HistoryEntry = {id: string; dateText: string; author: string; text: string; at: number; revision: number};
/** Newest first; «вы» unless the server marks the author as Gora; a version without a date still has a row. */
export function historyEntries(list: readonly PageHistory[]): HistoryEntry[] {
  return list.map(item => {
    const at = toMs(item.createdAt) ?? 0, by = String(item.actor ?? (item as {authorKind?: string}).authorKind ?? '').toLowerCase();
    return {id: item.id, at, revision: item.revision, dateText: at ? `${shortDate(at)}, ${new Date(at).toLocaleTimeString('ru-RU', {hour: '2-digit', minute: '2-digit'})}` : `Версия ${item.revision}`, author: /agent|gora|ai/.test(by) ? 'Gora' : 'вы', text: snapshotText(item)};
  }).sort((a, b) => b.at - a.at || b.revision - a.revision);
}
/** The text of a version: the server stores the whole page as a JSON `snapshot` (Markdown, or the plain `content` of an older page). */
export function snapshotText(item: PageHistory): string {
  const raw = (item as {markdown?: unknown}).markdown;
  if (typeof raw === 'string') return raw;
  if (typeof item.snapshot !== 'string' || !item.snapshot) return '';
  try {
    const page = JSON.parse(item.snapshot) as {contentMarkdown?: unknown; content?: unknown};
    return typeof page.contentMarkdown === 'string' ? page.contentMarkdown : typeof page.content === 'string' ? page.content : '';
  } catch {return '';}
}
export const versionSize = (text: string) => fileSize(new TextEncoder().encode(text).length);
export const openComments = (list: readonly PageComment[]) => list.filter(comment => !comment.resolved);
/** Open ones in order, the resolved ones folded apart (shown as «Решённые N»). */
export function splitComments(list: readonly PageComment[]) {
  const at = (comment: PageComment) => toMs(comment.createdAt) ?? 0;
  const sorted = [...list].sort((a, b) => at(a) - at(b));
  return {open: sorted.filter(comment => !comment.resolved), resolved: sorted.filter(comment => !!comment.resolved)};
}

/* ───────────── D38: the lines of a conversation with documents ───────────── */
/** «Источники: 7 заметок и 2 файла» (a part that is zero is left out; nothing at all gives null, so the line is not drawn). */
export function sourcesLine(notes: number, files: number): string | null {
  const part = (n: number, one: string, few: string, many: string) => n ? `${n} ${plural(n, one, few, many)}` : null;
  const parts = [part(notes, 'заметка', 'заметки', 'заметок'), part(files, 'файл', 'файла', 'файлов')].filter((item): item is string => !!item);
  return parts.length ? `Источники: ${parts.join(' и ')}` : null;
}
/** «вчера · 4 сообщения»: what the list shows under a conversation (a missing part is left out). */
export function conversationLine(updatedAt: string | number | null | undefined, messages: number | undefined, relativeText: (value: string | number | null | undefined) => string): string {
  const when = updatedAt ? relativeText(updatedAt) : '';
  const count = typeof messages === 'number' && messages > 0 ? `${messages} ${plural(messages, 'сообщение', 'сообщения', 'сообщений')}` : '';
  return [when, count].filter(Boolean).join(' · ');
}
/** The title of a conversation that has none yet: Gora names it by the first question, until then «Новая беседа». */
export const conversationTitle = (name: string | null | undefined) => (name ?? '').trim() || 'Новая беседа';
