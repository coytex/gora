import {fileSize} from '../../format';
import type {IconName} from '../../icons';
import {OFFLINE_CODES} from '../../gora/contracts/errors';

/** What was shared: phone files (picked natively, already counted and sized) or a text/link. */
export type SharedItem = {id: string; name: string; size: number | null; mime: string};
export type ShareActionId = 'ask' | 'project' | 'files' | 'note';
export type ShareAction = {id: ShareActionId; title: string; line: string; icon: IconName};

/** The size in Russian typography: «4,2 МБ». */
const size = (bytes: number | null | undefined) => fileSize(bytes).replace('.', ',');
const plural = (n: number, one: string, few: string, many: string) => n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many;
/** The first words of a shared text, on one line («Купить хлеб и молоко…»). */
export const textGist = (text: string, max = 48) => {const flat = text.replace(/\s+/gu, ' ').trim(); return flat.length > max ? `${flat.slice(0, max).replace(/\s+\S*$/u, '')}…` : flat;};
/** «3 файла · 4,2 МБ», the name of a single file, or «Текст» with its first words. 100+ files stay a number and a size. */
export function shareSubtitle(items: readonly SharedItem[] | null, text: string | null): string {
  if (items === null && text === null) return 'Читаем…';
  if (text && !items?.length) return `Текст · ${textGist(text, 32)}`;
  if (!items?.length) return 'Нечего отправлять';
  if (items.length === 1) return [items[0].name, size(items[0].size)].filter(Boolean).join(' · ');
  const total = items.reduce((sum, item) => sum + (item.size ?? 0), 0);
  return [`${items.length} ${plural(items.length, 'файл', 'файла', 'файлов')}`, size(total)].filter(Boolean).join(' · ');
}
/** The thumbnails/rows of the preview: up to four, and how many more. */
export const previewOf = (items: readonly SharedItem[]) => ({shown: items.slice(0, 4), rest: Math.max(0, items.length - 4)});
export const glyphOf = (item: Pick<SharedItem, 'mime' | 'name'>): IconName => /^image\//u.test(item.mime) ? 'image' : /^video\//u.test(item.mime) ? 'video' : /^audio\//u.test(item.mime) ? 'volume' : /\.(txt|md|pdf|docx?)$/iu.test(item.name) || /^text\//u.test(item.mime) ? 'file-text' : 'file';

/** Which of the three actions a phone with this role may offer. */
export type ShareAccess = {chats: boolean; projects: boolean; files: boolean; hub: boolean};
export function shareActions(isText: boolean, access: ShareAccess): ShareAction[] {
  const out: ShareAction[] = [];
  if (access.chats) out.push({id: 'ask', title: 'Спросить Gora', line: isText ? 'Текст попадёт в поле, ничего не уйдёт само' : 'Вложение появится в поле, ничего не уйдёт само', icon: 'sparkles'});
  if (access.projects) out.push({id: 'project', title: 'В проект…', line: 'Выбрать проект, вложение в его чате', icon: 'folder'});
  if (isText) {if (access.hub) out.push({id: 'note', title: 'В заметку', line: 'В последнее пространство', icon: 'notebook-pen'});}
  else if (access.files) out.push({id: 'files', title: 'В файлы', line: 'Выбрать папку на сервере', icon: 'upload'});
  return out;
}
/** A failure that means «no link» (nothing is queued for later: the owner is asked to open Gora and repeat). */
const OFFLINE = new Set<string>(['SERVER_UNAVAILABLE', 'PAIR_HOST_UNREACHABLE', ...OFFLINE_CODES]);
export const isOfflineFailure = (code: string | null | undefined) => !!code && OFFLINE.has(code);
export const OFFLINE_SHARE = 'Нет связи. Не отправлено. Откройте Gora и повторите.';
export const NO_SHARE = 'Этот телефон не может отправлять в Gora';
/** A title for a note made of a shared text: its first line or words. */
export const noteTitleOf = (text: string) => textGist(text.split('\n').find(line => line.trim()) ?? '', 60) || 'Без названия';
