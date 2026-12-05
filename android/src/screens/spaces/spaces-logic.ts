import {plural, shortDate} from '../../format';
import type {TrashedFolder, TrashedSpace} from '../../gora/contracts';
import {isPinned, noteTime, toMs, type NoteSummary, type Space} from './model';

/** D33/D34/D40: the pure parts of Пространства (what a section holds, the words of a row, the order of a trash). */
export const RECENT = 4;
/** «Закреплённые»: pinned notes, newest first. */
export const pinnedNotes = <T extends NoteSummary>(notes: readonly T[]): T[] => notes.filter(isPinned).sort((a, b) => noteTime(b) - noteTime(a));
/** «Недавние»: the four latest notes that are not pinned (a pinned note is already above). */
export const recentNotes = <T extends NoteSummary>(notes: readonly T[], limit = RECENT): T[] => notes.filter(note => !isPinned(note)).sort((a, b) => noteTime(b) - noteTime(a)).slice(0, limit);

/** «3 года назад · Поездка в Сочи» for the row «В этот день»; a note of this very year is not one (null). */
export function onThisDayLine(item: {title: string; yearsAgo?: number; createdAt?: string | number | null}, now = new Date()): string | null {
  let years = item.yearsAgo;
  if (years === undefined) {const at = toMs(item.createdAt); if (at === null) return null; years = now.getFullYear() - new Date(at).getFullYear();}
  if (!Number.isFinite(years) || years < 1) return null;
  return `${years} ${plural(years, 'год', 'года', 'лет')} назад · ${item.title.trim() || 'Без названия'}`;
}

/** The second line of a space: its description, else how many folders it has, else just «Заметки». */
export function spaceMeta(space: Pick<Space, 'description'>, folders: number): string {
  const text = space.description?.trim();
  return text || (folders ? `${folders} ${plural(folders, 'папка', 'папки', 'папок')}` : 'Заметки');
}
/** «пространство · вчера» (the part that is not known is left out). */
export function noteWhere(spaceName: string | undefined, whenText: string): string {return [spaceName, whenText].filter(Boolean).join(' · ');}

export type NoteSort = 'new' | 'old';
/** «Все заметки»: the notes of the chosen space (all when none), newest or oldest first. */
export function allNotesView<T extends NoteSummary>(notes: readonly T[], spaceId: string | 'all', sort: NoteSort): T[] {
  const list = spaceId === 'all' ? [...notes] : notes.filter(note => note.spaceId === spaceId);
  return list.sort((a, b) => sort === 'new' ? noteTime(b) - noteTime(a) : noteTime(a) - noteTime(b));
}

/** The first row of a search: «Спросить Gora: «запрос»» (the query is cut short for the row, not for the question). */
export const askRow = (query: string) => `Спросить Gora: «${query.length > 40 ? query.slice(0, 40).trimEnd() + '…' : query}»`;

/** D40: «удалена 3 дня назад» and, for a folder, «из «Работа»». */
export function trashLine(item: {deletedAt?: string | number | null; spaceName?: string | null}, folder: boolean, now = Date.now()): string {
  const at = toMs(item.deletedAt), parts: string[] = [];
  if (at) {
    const days = Math.floor((now - at) / 86_400_000);
    parts.push(days <= 0 ? 'удалена сегодня' : days === 1 ? 'удалена вчера' : days < 7 ? `удалена ${days} ${plural(days, 'день', 'дня', 'дней')} назад` : `удалена ${shortDate(at)}`);
  }
  if (folder && item.spaceName) parts.push(`из «${item.spaceName}»`);
  return parts.join(' · ');
}
export type TrashRows = {spaces: TrashedSpace[]; folders: TrashedFolder[]};
const newest = <T extends {deletedAt?: string | number | null}>(list: readonly T[]) => [...list].sort((a, b) => (toMs(b.deletedAt) ?? 0) - (toMs(a.deletedAt) ?? 0));
/** The trash from either answer of the server: `organizationTrash` (both parts), or the two history lists; missing parts are empty. Folder rows get their space's name. */
export function trashRows(raw: {spaces?: TrashedSpace[]; folders?: TrashedFolder[]} | null | undefined, spaces: readonly Pick<Space, 'id' | 'name'>[]): TrashRows {
  const names = new Map(spaces.map(space => [space.id, space.name] as const));
  return {spaces: newest(raw?.spaces ?? []), folders: newest(raw?.folders ?? []).map(folder => ({...folder, spaceName: folder.spaceName ?? (folder.spaceId ? names.get(folder.spaceId) ?? null : null)}))};
}
export const trashEmpty = (rows: TrashRows) => !rows.spaces.length && !rows.folders.length;
/** Where a deleted space's notes may go: every other space (the default one first); none means the space cannot be deleted. */
export const deleteTargets = (spaces: readonly Space[], spaceId: string): Space[] => spaces.filter(space => space.id !== spaceId).sort((a, b) => Number(b.id === 'diary-default') - Number(a.id === 'diary-default'));
export const DEFAULT_SPACE = 'diary-default';

/** The notes of an export as one text for the share sheet: each under its path, split by a rule. The phone has no archive writer, so pictures stay out. */
export const EXPORT_LIMIT = 400_000;
export function exportText(list: readonly {path: string; content: string; assets?: readonly unknown[]}[]): {kind: 'empty'} | {kind: 'big'} | {kind: 'ok'; text: string; pictures: boolean} {
  if (!list.length) return {kind: 'empty'};
  const text = list.map(item => `<!-- ${item.path} -->\n${item.content}`).join('\n\n---\n\n');
  if (text.length > EXPORT_LIMIT) return {kind: 'big'};
  return {kind: 'ok', text, pictures: list.some(item => !!item.assets?.length)};
}

/**
 * C-11: the optimistic overlay of the note rows (pin, move) on top of the loaded list. A patch that carries the revision the server
 * answered with stops applying as soon as the loaded row is that revision or newer, so a later change on another device (or in the open
 * note) is never hidden behind it and the next move/delete uses the row's own revision. A patch without a revision is still in flight.
 */
export type NotePatch = Partial<NoteSummary>;
export function overlayNotes<T extends NoteSummary>(notes: readonly T[], hidden: readonly string[], patched: Readonly<Record<string, NotePatch>>): T[] {
  return notes.filter(note => !hidden.includes(note.id)).map(note => {
    const patch = patched[note.id];
    if (!patch || (typeof patch.revision === 'number' && note.revision >= patch.revision)) return note;
    return {...note, ...patch};
  });
}
