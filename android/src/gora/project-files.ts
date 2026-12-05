import {call, errorCode} from '../native';
import {fileSize, relative} from '../format';
import {OFFLINE_CODES} from './contracts/errors';
import {ROLE_FORBIDDEN, roleForbidden} from './device-access';
import {writeFailureText} from './write-error';
import {procedureMissing} from './capabilities';
import type {IconName} from '../icons';
import type {ProjectDirEntry, ReadBinaryResult, ReadTextResult} from './contracts';

/**
 * B21 «Файлы проекта» and B22 «Просмотр файла»: the project's folder on the server (`files.listDir`, `files.search`, `files.readTextFile`,
 * `files.readBinaryFile`, `files.renameFile`, `files.deleteFile`), not the Диск Gora. Pure parts are tested in `__tests__/project-files.test.ts`.
 */
export type DirRow = {name: string; /** relative to the project folder */ path: string; folder: boolean; icon: IconName; line: string};

/** Folders that are never listed unless searched for. */
const HIDDEN_NAMES = new Set(['node_modules']);
export const isHidden = (name: string) => name.startsWith('.') || HIDDEN_NAMES.has(name);
const IMAGE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|heic|avif)$/iu, VIDEO = /\.(mp4|mov|webm|mkv|avi|m4v)$/iu, PDF = /\.pdf$/iu, MARKDOWN = /\.(md|markdown|mdx)$/iu;
export const iconFor = (name: string, folder: boolean): IconName => folder ? 'folder' : IMAGE.test(name) ? 'image' : VIDEO.test(name) ? 'video' : 'file';

/** «12 КБ · изменён 3 ч назад» for what the server told; a folder says how many things it holds when that is known. Nothing is invented. */
export function entryLine(entry: Pick<ProjectDirEntry, 'type' | 'size' | 'mtimeMs' | 'count'>): string {
  const when = typeof entry.mtimeMs === 'number' && entry.mtimeMs > 0 ? `изменён ${relative(entry.mtimeMs)}` : '';
  if (entry.type === 'folder') return [typeof entry.count === 'number' ? `${entry.count} элем.` : '', when].filter(Boolean).join(' · ');
  return [entry.size ? fileSize(entry.size) : '', when].filter(Boolean).join(' · ');
}

/** The rows of one level: folders first, then files, each by name; hidden names stay out. */
export function dirRows(entries: ProjectDirEntry[] | null | undefined, showHidden = false): DirRow[] {
  const rows = (Array.isArray(entries) ? entries : []).filter(entry => entry && typeof entry.name === 'string' && typeof entry.path === 'string' && (showHidden || !isHidden(entry.name)))
    .map(entry => ({name: entry.name, path: entry.path, folder: entry.type === 'folder', icon: iconFor(entry.name, entry.type === 'folder'), line: entryLine(entry)}));
  return rows.sort((a, b) => a.folder === b.folder ? a.name.localeCompare(b.name, 'ru', {sensitivity: 'base', numeric: true}) : a.folder ? -1 : 1);
}
export const searchRows = (hits: Array<{path: string; type: 'file' | 'folder'}> | null | undefined): DirRow[] => (Array.isArray(hits) ? hits : []).filter(hit => hit && typeof hit.path === 'string')
  .map(hit => {const folder = hit.type === 'folder', name = hit.path.slice(hit.path.lastIndexOf('/') + 1); return {name, path: hit.path, folder, icon: iconFor(name, folder), line: hit.path.includes('/') ? hit.path.slice(0, hit.path.lastIndexOf('/')) : ''};});

export type Crumb = {label: string; dir: string};
/** «проект › src › components»: every level with the folder it opens. */
export function crumbs(projectName: string, dir: string): Crumb[] {
  const parts = dir.split('/').filter(Boolean);
  return [{label: projectName, dir: ''}, ...parts.map((part, index) => ({label: part, dir: parts.slice(0, index + 1).join('/')}))];
}
export const parentDir = (dir: string) => dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
/** The server path of a project file (the project folder never ends with a slash here). */
export const absolutePath = (root: string, relativePath: string) => `${root.replace(/\/+$/u, '')}/${relativePath.replace(/^\/+/u, '')}`;

/** A name for the rename sheet: what the server would refuse is said before it is asked. */
export function renameProblem(name: string, current: string): string {
  const value = name.trim();
  if (!value) return 'Введите имя';
  if (value === current) return '';
  if (/[/\\\0]/u.test(value)) return 'В имени не может быть косой черты';
  if (value === '.' || value === '..') return 'Такое имя нельзя';
  if (value.length > 255) return 'Имя слишком длинное';
  return '';
}

export type ViewKind = 'text' | 'markdown' | 'image' | 'pdf' | 'other';
export function viewKind(name: string): ViewKind {
  if (IMAGE.test(name)) return 'image';
  if (PDF.test(name)) return 'pdf';
  if (VIDEO.test(name)) return 'other';
  if (MARKDOWN.test(name)) return 'markdown';
  return 'text';
}

/** A text over this size shows its first lines and «Показать дальше». */
export const BIG_TEXT = 512 * 1024;
export const TEXT_LINES = 2000;
export const READ_LIMIT = 5 * 1024 * 1024;
export type TextView = {lines: string[]; total: number; more: boolean};
export function textView(content: string, bytes: number, parts: number): TextView {
  const all = content.replace(/\r\n/g, '\n').split('\n');
  if (all.length && all[all.length - 1] === '' && all.length > 1) all.pop();
  if (bytes <= BIG_TEXT) return {lines: all, total: all.length, more: false};
  const limit = Math.min(all.length, parts * TEXT_LINES);
  return {lines: all.slice(0, limit), total: all.length, more: limit < all.length};
}

export type FileLoad =
  | {state: 'text'; content: string; size: number} | {state: 'image'; uri: string; size: number} | {state: 'big'; size: number}
  | {state: 'binary'; size: number} | {state: 'missing'} | {state: 'old'} | {state: 'denied'} | {state: 'offline'} | {state: 'error'; text: string};

/** Reads a file for the viewer: text as text, an image as a data address, anything else as «нельзя показать». */
export async function loadFile(root: string, relativePath: string, kind: ViewKind): Promise<FileLoad> {
  const filePath = absolutePath(root, relativePath);
  try {
    if (kind === 'image') {
      const result = await call<ReadBinaryResult>('files.readBinaryFile', {filePath});
      if (!result?.ok) return result?.reason === 'not-found' ? {state: 'missing'} : {state: 'big', size: result?.byteLength ?? 0};
      return {state: 'image', uri: `data:${result.mimeType};base64,${result.data}`, size: result.byteLength};
    }
    if (kind === 'pdf' || kind === 'other') return {state: 'binary', size: 0};
    const result = await call<ReadTextResult>('files.readTextFile', {filePath});
    if (!result) return {state: 'error', text: 'Сервер не ответил'};
    if (result.ok) return {state: 'text', content: result.content, size: result.byteLength};
    if (result.reason === 'not-found') return {state: 'missing'};
    return result.reason === 'too-large' ? {state: 'big', size: result.byteLength} : {state: 'binary', size: result.byteLength};
  } catch (failure) {
    if (roleForbidden(failure) || errorCode(failure) === ROLE_FORBIDDEN) return {state: 'denied'};
    if (OFFLINE_CODES.includes(errorCode(failure))) return {state: 'offline'};
    if (procedureMissing(failure)) return {state: 'old'};
    return {state: 'error', text: writeFailureText(failure)};
  }
}
/** Recently opened files stay readable without a link (the last twelve). */
const recent = new Map<string, FileLoad>();
export const rememberFile = (key: string, value: FileLoad) => {if (value.state === 'text' || value.state === 'image') {recent.delete(key); recent.set(key, value); if (recent.size > 12) recent.delete(recent.keys().next().value!);}};
export const recalledFile = (key: string): FileLoad | undefined => recent.get(key);
export const forgetFiles = () => recent.clear();

export const sizeLine = (path: string, size: number) => [path, fileSize(size)].filter(Boolean).join(' · ');
export const deleteTitle = (name: string) => `Удалить ${name}?`;
export const DELETE_TEXT = 'Файл удалится из папки проекта на сервере.';
export const DELETE_FOLDER_TEXT = 'Папка удалится из папки проекта на сервере вместе со всем, что в ней.';
