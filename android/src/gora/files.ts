import {NativeEventEmitter, NativeModules, PermissionsAndroid, Platform} from 'react-native';
import {call, rpcPath} from '../native';

/**
 * 2.0.0-beta.4 «Файлы» (server change add-file-manager, openspec/changes/add-file-manager/mobile-contract.md).
 * tRPC `fileManager.*` goes through `call`/`useResource` like every other procedure; bytes (thumbnails, previews,
 * downloads, uploads) go through native methods of NativeModules.GoraNative (FilesBridge.kt): the device token never
 * reaches JS. Paths are `<rootId>/<relative>`.
 */
/**
 * The camera app needs our CAMERA runtime permission: the merged manifest declares it (the QR scanner library), and then Android
 * refuses ACTION_IMAGE_CAPTURE / ACTION_VIDEO_CAPTURE without it. Asked right before «Сделать фото» / «Снять видео» (beta.38).
 */
export async function cameraAllowed(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    if (await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.CAMERA)) return true;
    return await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA) === PermissionsAndroid.RESULTS.GRANTED;
  } catch {return true;}
}
export const CAMERA_DENIED = 'Нет доступа к камере — разрешите его Gora в настройках Android.';
export type FileEntry = {name: string; path: string; kind: 'dir' | 'file'; size: number; mtimeMs: number; mime: string | null;
  /** 2.0.0-beta.38 (server files-manager): permission bits, symlink info, read-only, «Помеченные», when it was opened («Недавние»). */
  mode?: number; link?: {target: string; path: string | null; broken: boolean} | null; readOnly?: boolean; starred?: boolean; openedAt?: number};
/** `fileManager.stat`: the entry plus rights, owner, dates and (folders) how many items it holds. */
export type FileStat = FileEntry & {permissions?: string; uid?: number; gid?: number; owner?: string | null; group?: string | null; createdMs?: number | null; changedMs?: number; itemCount?: number | null; category?: string};
/** A server job as `fileManager.jobs` gives it (zip or unzip): `title` names it, `done` / `total` are bytes, `result` is the archive (or the folder) it made, `target` the folder it writes into. */
export type FileJob = {id: string; kind: 'compress' | 'extract' | string; state: 'running' | 'done' | 'failed' | 'cancelled' | string; title?: string | null; done?: number; total?: number; files?: number; skipped?: number; result?: FileEntry | null; error?: string | null; sources?: string[]; target?: string | null; startedAt?: number; finishedAt?: number | null};
export type FileVersion = {id: string; savedAt: number; size: number; sha256: string};
export type FolderSize = {path: string; state: 'running' | 'done' | 'failed'; size: number; files: number; dirs: number; error: string | null};
export type ContentHit = {path: string; name: string; matches: {line: number; text: string}[]};
export type TextFile = {path: string; name: string; text: string; truncated: boolean; binary: boolean; size: number; mtimeMs: number; revision: string | null};
export type Conflict = 'error' | 'replace' | 'keepBoth' | 'skip';
export type TrashEntry = {id: string; name: string; originalPath: string; kind: 'dir' | 'file'; size: number; deletedAt: number | string};
export type Root = {id: string; label: string};
export type Note = {path: string; name: string; text: string; revision: string; mtimeMs: number; size: number};
/** A file picked on the phone (gallery/camera/SAF/share sheet), held natively until uploaded. */
export type Picked = {id: string; name: string; size: number | null; mime: string; relativeDir?: string | null};
/** 2.0.0-beta.38: a picked phone folder (OPEN_DOCUMENT_TREE): its files with `relativeDir` (starting with the folder's name) and its empty folders. */
/** `truncatedBy`: 5000 files ('limit') or 32 levels ('depth'). `skipped`: names the server would refuse, left out (at most 20 listed). */
export type PickedFolder = {name: string; items: Picked[]; emptyDirs: string[]; truncated: boolean; truncatedBy?: 'limit' | 'depth' | null; skipped?: string[]; skippedCount?: number};
export type UploadState = 'queued' | 'hashing' | 'uploading' | 'publishing' | 'done' | 'failed' | 'cancelled';
export type Upload = {id: string; name: string; dir: string; size: number; sent: number; state: UploadState; error?: string | null; entry?: FileEntry | null; relativeDir?: string | null};

type Raw = {
  filesThumb(path: string, size: number): Promise<string>;
  filesImage(path: string, maxSide: number): Promise<string>;
  filesDownload(path: string): Promise<string>;
  filesOpen(path: string): Promise<boolean>;
  filesShare(pathsJson: string): Promise<boolean>;
  filesSaveToDevice(path: string): Promise<string>;
  filesSaveToGallery?(path: string): Promise<string>;
  filesPick(source: string): Promise<string>;
  filesUpload(dir: string, idsJson: string): Promise<void>;
  filesUploads(): Promise<string>;
  filesUploadRetry(id: string): Promise<void>;
  filesUploadCancel(id: string): Promise<void>;
  filesSharedIn(): Promise<string>;
  filesCloseShare(): Promise<void>;
  filesCloseShareKeep?(): Promise<void>;
  filesSharedText?(): Promise<string | null>;
  noteImage(source: string): Promise<string | null>;
  filesPickFolder?(): Promise<string>;
  filesUploadForget?(idsJson: string): Promise<void>;
  filesReleasePicks?(idsJson: string): Promise<void>;
  filesZip?(pathsJson: string, name: string, action: string): Promise<string>;
  filesPdfOpen?(path: string): Promise<string>;
  filesPdfPage?(path: string, index: number, width: number): Promise<string>;
  filesPdfClose?(path: string): Promise<void>;
};
const raw = () => NativeModules.GoraNative as (Raw & object) | undefined;
const json = <T,>(value: string | null | undefined, fallback: T): T => {try {return value ? JSON.parse(value) as T : fallback;} catch {return fallback;}};
let emitter: NativeEventEmitter | null = null;
const events = () => {if (!raw()) return null; emitter ??= new NativeEventEmitter(raw() as never); return emitter;};

export const files = {
  available: () => typeof raw()?.filesThumb === 'function',
  /** JPEG thumbnail as a data URI; rejects with NO_THUMB (HTTP 415) when the type has none. */
  thumb: async (path: string, size = 256) => json<{dataUri: string}>(await raw()!.filesThumb(path, size), {dataUri: ''}).dataUri,
  /** Downscaled image for viewers and notes. */
  image: async (path: string, maxSide = 2048) => json<{dataUri: string; width: number; height: number}>(await raw()!.filesImage(path, maxSide), {dataUri: '', width: 4, height: 3}),
  /** Streams the file into the app cache; `transfer` events report progress. */
  download: async (path: string) => json<{uri: string; name: string; mime: string; size: number}>(await raw()!.filesDownload(path), {uri: '', name: '', mime: '', size: 0}),
  /** Opens the file in another app (video/audio/PDF/office): download to cache, then ACTION_VIEW. */
  open: (path: string) => raw()!.filesOpen(path),
  share: (paths: string[]) => raw()!.filesShare(JSON.stringify(paths)),
  saveToDevice: (path: string) => raw()!.filesSaveToDevice(path),
  /** A24 (Н-A4): a picture into the gallery, album «Gora»; absent on a build without it (the viewer then shows «Поделиться» only). */
  canSaveToGallery: () => typeof raw()?.filesSaveToGallery === 'function',
  saveToGallery: (path: string) => raw()!.filesSaveToGallery!(path),
  pick: async (source: 'gallery' | 'camera' | 'video' | 'files') => json<Picked[]>(await raw()!.filesPick(source), []),
  /** 2.0.0-beta.38: the system folder picker, walked natively; null when cancelled. */
  pickFolder: async () => {const value = await raw()?.filesPickFolder?.(); return value ? json<PickedFolder | null>(value, null) : null;},
  /** Folders and selections as one zip (`POST /files/zip`): «save» → «Загрузки» (returns the saved name), «share» → the share sheet. */
  zip: async (paths: string[], name: string, action: 'save' | 'share') => {
    const zip = raw()?.filesZip; if (!zip) throw new Error('Обновите приложение: архивы появились в 2.0.0-beta.38');
    return zip(JSON.stringify(paths), name, action);
  },
  canZip: () => typeof raw()?.filesZip === 'function',
  /** In-app PDF (Android PdfRenderer over a cached download): page count, then pages as JPEG data URIs. */
  pdfOpen: async (path: string) => json<{pages: number}>(await raw()!.filesPdfOpen!(path), {pages: 0}),
  pdfPage: async (path: string, index: number, width: number) => json<{dataUri: string; width: number; height: number}>(await raw()!.filesPdfPage!(path, index, width), {dataUri: '', width: 1, height: 1}),
  pdfClose: (path: string) => raw()?.filesPdfClose?.(path) ?? Promise.resolve(),
  canPdf: () => typeof raw()?.filesPdfOpen === 'function',
  upload: (dir: string, ids: string[]) => raw()!.filesUpload(dir, JSON.stringify(ids)),
  uploads: async () => json<Upload[]>(await raw()?.filesUploads?.(), []),
  retry: (id: string) => raw()!.filesUploadRetry(id),
  cancel: (id: string) => raw()!.filesUploadCancel(id),
  /** 2.0.0-beta.38: finished/failed rows the owner hid are not offered again after a restart (the queue is saved natively). */
  forget: (ids: string[]) => raw()?.filesUploadForget?.(JSON.stringify(ids)) ?? Promise.resolve(),
  /** Picks that never reached the queue (a folder upload that stopped): dropped natively with the folder grant. */
  releasePicks: (ids: string[]) => ids.length ? raw()?.filesReleasePicks?.(JSON.stringify(ids)) ?? Promise.resolve() : Promise.resolve(),
  /** Files handed over by the Android share sheet («Отправить в Гору»). */
  sharedIn: async () => json<Picked[]>(await raw()?.filesSharedIn?.(), []),
  closeShare: () => raw()?.filesCloseShare?.() ?? Promise.resolve(),
  /** D46: the share sheet goes away but what it queued for upload stays (the files wait in a composer). */
  closeShareKeep: () => raw()?.filesCloseShareKeep?.() ?? raw()?.filesCloseShare?.() ?? Promise.resolve(),
  /** D46: the text or link that was shared (no file), or null. */
  sharedText: async (): Promise<string | null> => (await raw()?.filesSharedText?.()) ?? null,
  /** A photo for a note: downscaled JPEG (≤ 2560 px) as base64, or null when cancelled. */
  noteImage: async (source: 'camera' | 'gallery') => json<{name: string; base64: string; width: number; height: number} | null>(await raw()!.noteImage(source), null),
  onUpload(listener: (upload: Upload) => void): () => void {
    const sub = events()?.addListener('filesUpload', value => {try {listener(JSON.parse(String(value)) as Upload);} catch {/* ignore */}});
    return () => sub?.remove();
  },
  onTransfer(listener: (event: {path: string; done: number; total: number}) => void): () => void {
    const sub = events()?.addListener('filesTransfer', value => {try {listener(JSON.parse(String(value)));} catch {/* ignore */}});
    return () => sub?.remove();
  },
};

/** tRPC helpers (fileManager.*). */
export const fm = {
  list: (path: string, sort = 'name', direction = 'asc', showHidden = false) => rpcPath('fileManager.list', {path, sort, direction, ...(showHidden ? {showHidden} : {})}),
  roots: () => rpcPath('fileManager.roots'),
  trashList: () => rpcPath('fileManager.trashList'),
  readNote: (path: string) => call<Note>('fileManager.readNote', {path}),
  writeNote: (path: string, text: string, baseRevision: string) => call<{revision: string; mtimeMs: number; size: number}>('fileManager.writeNote', {path, text, baseRevision}, true),
  createNote: (dir: string, title?: string) => call<FileEntry>('fileManager.createNote', {dir, ...(title ? {title} : {})}, true),
  uploadImage: (dir: string, name: string, base64: string) => call<FileEntry>('fileManager.uploadImage', {dir, name, base64}, true),
  rename: (path: string, name: string) => call<FileEntry>('fileManager.rename', {path, name}, true),
  mkdir: (parent: string, name: string) => call<FileEntry>('fileManager.mkdir', {parent, name}, true),
  /** `a/b/c` under `parent`; existing folders are reused. */
  mkdirp: (parent: string, path: string) => call<FileEntry>('fileManager.mkdirp', {parent, path}, true),
  /** `onConflict` «error» (default) throws CONFLICT on a name clash; the owner then picks replace / keepBoth / skip. */
  move: (paths: string[], to: string, onConflict?: Conflict) => call<FileEntry[]>('fileManager.move', {paths, to, ...(onConflict && onConflict !== 'error' ? {onConflict} : {})}, true),
  copy: (paths: string[], to: string, onConflict?: Conflict) => call<FileEntry[]>('fileManager.copy', {paths, to, ...(onConflict && onConflict !== 'error' ? {onConflict} : {})}, true),
  trash: (paths: string[]) => call<TrashEntry[]>('fileManager.trash', {paths}, true),
  restore: (ids: string[]) => call<FileEntry[]>('fileManager.restore', {ids}, true),
  purge: (ids?: string[]) => call<{purged: number}>('fileManager.purge', ids ? {ids} : {}, true),
  search: (query: string, path?: string) => call<FileEntry[]>('fileManager.search', {query, ...(path ? {path} : {}), limit: 200}),
  /** Search with filters (type, size, date, hidden): the input comes from `searchInput` in screens/files/logic.ts. */
  searchWith: (input: Record<string, unknown>) => call<FileEntry[]>('fileManager.search', input),
  searchContent: (query: string, path?: string, showHidden = false) => call<{files: ContentHit[]; truncated: boolean; tool?: string}>('fileManager.searchContent', {query, ...(path ? {path} : {}), limit: 100, ...(showHidden ? {showHidden} : {})}),
  readText: (path: string) => call<{text: string; truncated: boolean; binary: boolean; size: number}>('fileManager.readText', {path, maxBytes: 512 * 1024}),
  /** The whole file (≤ 4 MiB) with its `revision` for the editor. */
  readTextFile: (path: string) => call<TextFile>('fileManager.readText', {path, maxBytes: 4 * 1024 * 1024}),
  writeText: (path: string, text: string, baseRevision: string) => call<{revision: string; mtimeMs: number; size: number}>('fileManager.writeText', {path, text, baseRevision}, true),
  createFile: (dir: string, name: string, text?: string) => call<FileEntry>('fileManager.createFile', {dir, name, ...(text !== undefined ? {text} : {})}, true),
  absolutePath: (path: string) => call<{path: string}>('fileManager.absolutePath', {path}),
  stat: (path: string) => call<FileStat>('fileManager.stat', {path}),
  du: (path: string, refresh = false) => call<FolderSize>('fileManager.du', {path, ...(refresh ? {refresh} : {})}),
  /** `recursive`: folders get `mode`, files inside get `filesMode` (the server falls back to `mode`, which would make every file executable). */
  chmod: (paths: string[], mode: number, recursive = false, filesMode?: number) =>
    call<{changed: number; failed: number}>('fileManager.chmod', {paths, mode, ...(recursive ? {recursive, ...(filesMode != null ? {filesMode} : {})} : {})}, true),
  versions: (path: string) => call<FileVersion[]>('fileManager.versions', {path}),
  readVersion: (path: string, id: string) => call<{text: string; binary: boolean; size: number; savedAt: number}>('fileManager.readVersion', {path, id}),
  restoreVersion: (path: string, id: string) => call<{revision: string; mtimeMs: number; size: number}>('fileManager.restoreVersion', {path, id}, true),
  usage: () => rpcPath('fileManager.usage'),
  /** D27: server jobs («Сжать в zip», «Распаковать»); an older server answers PROCEDURE_MISSING. */
  /** The server answers with the job itself (`id`); `dir` is the folder it writes into (the field is `dir`, not `to`). */
  compress: (paths: string[], dir?: string) => call<FileJob>('fileManager.compress', {paths, ...(dir ? {dir} : {})}, true),
  extract: (path: string, dir?: string) => call<FileJob>('fileManager.extract', {path, ...(dir ? {dir} : {})}, true),
  job: (id: string) => call<FileJob>('fileManager.job', {id}),
  star: (paths: string[]) => call<{ok: true}>('fileManager.star', {paths}, true),
  unstar: (paths: string[]) => call<{ok: true}>('fileManager.unstar', {paths}, true),
  starred: () => rpcPath('fileManager.starred'),
  recent: (limit = 50) => rpcPath('fileManager.recent', {limit}),
  markRecent: (path: string) => call<unknown>('fileManager.markRecent', {path}, true),
};
export const isNote = (name: string) => /\.(md|markdown)$/iu.test(name);
/** The drive's top folders under their own names: the server may send the folder name («workspaces», «library») as the label. */
const ROOT_NAMES = new Map([['workspaces', 'Проекты'], ['library', 'Библиотека'], ['home', 'Домашняя папка'], ['notes', 'Заметки']]);
/** An id nobody named is never shown raw: «shared» → «Shared», «my-files» → «My files». */
const humanId = (id: string) => {const text = id.replace(/[-_]+/gu, ' ').trim(); return text ? text.charAt(0).toLocaleUpperCase('ru-RU') + text.slice(1) : 'Папка';};
export const rootTitle = (root: {id: string; label?: string | null}): string => {
  const label = (root.label || '').trim(), id = root.id.trim();
  // A real label of the server wins (even over the id's translation); a label that only repeats a folder name is translated.
  if (label && label.toLowerCase() !== id.toLowerCase()) return ROOT_NAMES.get(label.toLowerCase()) ?? label;
  return ROOT_NAMES.get(id.toLowerCase()) ?? humanId(label || id);
};
/** `workspaces/gora/Входящие` → «Проекты › gora › Входящие». */
export const crumbsText = (path: string, roots: {id: string; label?: string | null}[]): string => {
  const [first, ...rest] = path.split('/').filter(Boolean);
  if (!first) return '';
  return [rootTitle(roots.find(root => root.id === first) ?? {id: first}), ...rest].join(' › ');
};
export const parentOf = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : path;
/** 2.0.0-beta.40 (contract C2): imports a server file inside the chat's folders into the asset store so a plain path the agent wrote opens like a card. */
export const chatFiles = {
  resolvePath: (chatId: string, path: string) => call<import('./assets').ResolvedPath>('chatFiles.resolvePath', {chatId, path}, true),
};
