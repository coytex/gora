import {useCallback, useEffect, useRef, useState} from 'react';
import {call} from '../native';
import {ERRORS_RU} from './errors-ru';
import {CAMERA_DENIED, cameraAllowed, files, fm, type Picked, type Upload} from './files';

/**
 * 2.0.0-beta.40 attachments of a chat message. Documents and full-resolution screenshots go through the existing upload path
 * (`files.upload`, FileUploads.kt: chunked, resumable, with progress) into `<project>/Входящие/<chatId>/` on the server and are named
 * in the message by the same mention token the desktop writes, `@[file:<n>|<server path>]`; the agent reads them from disk.
 * Nothing is shrunk: a screenshot reaches the agent as it is.
 */
export const INBOX = 'Входящие';
export type AttachSource = 'gallery' | 'camera' | 'files' | 'server';
export type Attachment = {
  id: string; name: string; size: number | null; mime: string;
  state: 'uploading' | 'done' | 'failed'; sent: number; path: string | null; error: string | null; fromServer?: boolean;
  /** false when a retry cannot succeed (the phone's file is gone or changed): the chip offers only «Убрать». */
  retryable?: boolean;
};

/** Drive folder (`<rootId>/<relative>`) of this chat's inbox: inside the project when it lies in the shared «workspaces» tree, else the library. */
export function inboxDrivePath(chatId: string, projectPath: string | null | undefined, workspacesAbsolute: string | null | undefined): string {
  const project = projectPath?.replace(/\/+$/u, ''), root = workspacesAbsolute?.replace(/\/+$/u, '');
  if (project && root && project.startsWith(root + '/')) return `workspaces/${project.slice(root.length + 1)}/${INBOX}/${chatId}`;
  return `library/${INBOX}/${chatId}`;
}

/** `@[file:<n>|<server path>]`, one per attachment in order (n counts from 1). `]` and line breaks are not allowed inside a token. */
export function mentionToken(index: number, path: string): string {
  return `@[file:${index}|${path.replace(/[\]\r\n]/gu, '_')}]`;
}
/** The message the agent receives: the typed text, then one token per ready attachment. */
export function withAttachments(text: string, attachments: Attachment[]): string {
  const tokens = attachments.filter(item => item.state === 'done' && item.path).map((item, index) => mentionToken(index + 1, item.path!));
  return [text.trim(), tokens.join('\n')].filter(Boolean).join('\n\n');
}
/** What the phone knows about files it attached in this session (by server path), so the sent message can show their size and kind. */
const sentMeta = new Map<string, {size: number | null; mime: string; name: string}>();
export function rememberAttachments(attachments: Attachment[]) {
  for (const item of attachments) if (item.state === 'done' && item.path) {sentMeta.set(item.path, {size: item.size, mime: item.mime, name: item.name}); if (sentMeta.size > 200) sentMeta.delete(sentMeta.keys().next().value!);}
}
export const attachmentMeta = (path: string) => sentMeta.get(path);
export const uploading = (attachments: Attachment[]) => attachments.some(item => item.state === 'uploading');
export const failedAttachments = (attachments: Attachment[]) => attachments.filter(item => item.state === 'failed');
/** Sending waits for uploads and refuses failed ones (they are retried or removed first). */
export const attachmentsReady = (attachments: Attachment[]) => !uploading(attachments) && !failedAttachments(attachments).length;
export const percent = (item: Pick<Attachment, 'size' | 'sent'>) => item.size && item.size > 0 ? Math.min(100, Math.round(item.sent / item.size * 100)) : 0;

/** The phone's own file is gone or was changed after picking: «Повторить» cannot help, the file has to be picked again. */
export const isTooLarge = (error: string | null | undefined) => /^HTTP_413(:\d+)?$/u.test(error ?? '');
export const isUnrecoverable = (error: string | null | undefined) => error === 'FILE_SOURCE_UNAVAILABLE' || error === 'FILE_CHANGED' || isTooLarge(error);
/** «Слишком большой файл (предел 2 ГиБ)»: the number is the server's own (`HTTP_413:<bytes>`); without it the server's limit is not known. */
const limitText = (bytes: number) => {
  const gib = bytes / 1073741824, mib = bytes / 1048576, fmt = (n: number) => (Math.round(n * 10) / 10).toLocaleString('ru-RU');
  return gib >= 1 ? `${fmt(gib)} ГиБ` : mib >= 1 ? `${fmt(mib)} МиБ` : `${Math.max(1, Math.round(bytes / 1024))} КиБ`;
};
export function tooLargeText(error: string | null | undefined): string {
  const bytes = Number(/^HTTP_413:(\d+)$/u.exec(error ?? '')?.[1] ?? NaN);
  return Number.isFinite(bytes) && bytes > 0 ? `Слишком большой файл (предел ${limitText(bytes)})` : 'Слишком большой файл';
}
export const UNRECOVERABLE_DETAIL = 'Файл на телефоне недоступен или изменился. Уберите его и выберите заново.';

/** Chip text for a failed upload: the native queue reports codes (`UPLOAD_FAILED`, `HTTP_404`…); already-Russian texts pass through. */
export function uploadErrorText(error: string | null | undefined): string {
  if (!error) return 'Не удалось загрузить';
  if (/[А-Яа-яЁё]/u.test(error)) return error;
  if (isTooLarge(error)) return tooLargeText(error);
  if (isUnrecoverable(error)) return 'Файл недоступен';
  if (ERRORS_RU[error]) return ERRORS_RU[error];
  if (/^HTTP_5\d\d$/u.test(error)) return 'Сервер не принял файл. Нажмите «Повторить».';
  return 'Не удалось загрузить. Нажмите «Повторить».';
}

/** Upload row (native queue) → composer chip state. */
export function applyUploadRow(list: Attachment[], row: Pick<Upload, 'id' | 'state' | 'sent' | 'size' | 'error'>, absolute?: string | null): Attachment[] {
  return list.map(item => {
    if (item.id !== row.id) return item;
    if (row.state === 'done') return {...item, state: 'done', sent: row.size, path: absolute ?? item.path, error: null};
    if (row.state === 'failed' || row.state === 'cancelled') return {...item, state: 'failed', error: uploadErrorText(row.error), retryable: !isUnrecoverable(row.error)};
    return {...item, state: 'uploading', sent: row.sent, error: null, retryable: undefined};
  });
}

/** Absolute folder of a project on the server (null when unknown). */
export async function projectPathOf(projectId: string | null | undefined): Promise<string | null> {
  if (!projectId) return null;
  const overview = await call<{id: string; path: string}[]>('projectOrchestrator.overview').catch(() => null);
  return overview?.find(project => project.id === projectId)?.path ?? null;
}

async function resolveInbox(chatId: string, projectId: string | null): Promise<string> {
  const projectPath = await projectPathOf(projectId);
  const workspaces = projectPath ? (await fm.absolutePath('workspaces').catch(() => null))?.path ?? null : null;
  const dir = inboxDrivePath(chatId, projectPath, workspaces);
  const [root, ...rest] = dir.split('/');
  await fm.mkdirp(root, rest.join('/'));
  return dir;
}

/**
 * Starts the upload of files already picked on the phone (the share sheet, the picker) into the inbox of [chatId]: the folder is made,
 * the native queue takes the files. Callers show the chips themselves (`useAttachments().adopt`); a failure here is the caller's to show.
 */
export async function startInboxUpload(picked: Pick<Picked, 'id'>[], chatId: string, projectId: string | null): Promise<void> {
  const dir = await resolveInbox(chatId, projectId);
  await files.upload(dir, picked.map(item => item.id));
}
/** A chip for a file that was picked and is uploading (or about to). */
export const uploadingChip = (item: Pick<Picked, 'id' | 'name' | 'size' | 'mime'>): Attachment => ({id: item.id, name: item.name, size: item.size, mime: item.mime, state: 'uploading', sent: 0, path: null, error: null});

/** The composer's attachments for one chat: pick, upload with progress, retry, remove, add a file that already lies on the server. */
export function useAttachments(chat: {chatId: string | null; projectId: string | null}, onError: (text: string) => void) {
  const [items, setItems] = useState<Attachment[]>([]);
  const itemsRef = useRef(items); itemsRef.current = items;
  const waiting = useRef(new Set<string>());
  const onErrorRef = useRef(onError); onErrorRef.current = onError;
  const chatKey = chat.chatId ?? '';
  // A different chat starts with an empty composer (uploads already started go on natively; their chips are dropped).
  useEffect(() => {setItems([]); waiting.current.clear();}, [chatKey]);
  const handleRow = useCallback((row: Upload) => {
    if (!waiting.current.has(row.id)) return;
    const finished = row.state === 'done' && row.entry?.path;
    if (row.state === 'done' && !finished) {
      waiting.current.delete(row.id);
      setItems(list => list.map(item => item.id === row.id ? {...item, state: 'failed', error: 'Не удалось узнать путь файла на сервере'} : item));
      return;
    }
    if (!finished) {setItems(list => applyUploadRow(list, row)); if (row.state === 'failed' && isUnrecoverable(row.error)) onErrorRef.current(isTooLarge(row.error) ? tooLargeText(row.error) : UNRECOVERABLE_DETAIL); if (row.state === 'failed' || row.state === 'cancelled') waiting.current.delete(row.id); return;}
    waiting.current.delete(row.id);
    void fm.absolutePath(row.entry!.path).then(value => value.path, () => null).then(path => {
      setItems(list => applyUploadRow(list, row, path)
        .map(item => item.id === row.id && !item.path ? {...item, state: 'failed', error: 'Не удалось узнать путь файла на сервере'} : item));
    });
  }, []);
  useEffect(() => files.onUpload(handleRow), [handleRow]);
  /** Rows that finished before the chip listened (or whose event was dropped) are recovered from the native queue: a chip never stays «uploading» for a finished job. */
  const reconcile = useCallback(async () => {
    const rows = await files.uploads().catch(() => [] as Upload[]);
    for (const row of rows) if (waiting.current.has(row.id) && (row.state === 'done' || row.state === 'failed' || row.state === 'cancelled')) handleRow(row);
  }, [handleRow]);

  /** Files already picked natively (a gallery pick, the preview «Снимок») go through the same upload into «Входящие» as a picked one. */
  const addPicked = useCallback(async (picked: Picked[]) => {
    if (!chat.chatId || !picked.length) return;
    if (!files.available()) {onError('Загрузка недоступна на этом устройстве'); return;}
    setItems(list => [...list, ...picked.map<Attachment>(item => ({id: item.id, name: item.name, size: item.size, mime: item.mime, state: 'uploading', sent: 0, path: null, error: null}))]);
    picked.forEach(item => waiting.current.add(item.id));
    try {
      const dir = await resolveInbox(chat.chatId, chat.projectId);
      await files.upload(dir, picked.map(item => item.id));
      void reconcile();
    } catch (failure) {
      picked.forEach(item => waiting.current.delete(item.id));
      const text = (failure as {message?: string})?.message ?? '';
      setItems(list => list.map(item => picked.some(p => p.id === item.id) ? {...item, state: 'failed', error: /[А-Яа-яЁё]/u.test(text) ? text : 'Не удалось подготовить папку «Входящие»'} : item));
      void files.releasePicks(picked.map(item => item.id)).catch(() => {});
    }
  }, [chat.chatId, chat.projectId, onError, reconcile]);

  const add = useCallback(async (source: Exclude<AttachSource, 'server'>) => {
    if (!chat.chatId) return;
    if (!files.available()) {onError('Загрузка недоступна на этом устройстве'); return;}
    try {
      if (source === 'camera' && !(await cameraAllowed())) {onError(CAMERA_DENIED); return;}
      await addPicked(await files.pick(source));
    } catch (failure) {
      const code = (failure as {code?: string})?.code;
      if (code !== 'PICKER_CANCELLED' && code !== 'FILE_SOURCE_CANCELLED') onError(String((failure as {message?: string})?.message || 'Не удалось выбрать файл'));
    }
  }, [addPicked, chat.chatId, onError]);

  /** Files picked elsewhere (the share sheet) whose upload into this chat's inbox is already running: their chips join the composer. */
  const adopt = useCallback((picked: Pick<Picked, 'id' | 'name' | 'size' | 'mime'>[]) => {
    setItems(list => [...list, ...picked.filter(item => !list.some(entry => entry.id === item.id)).map(uploadingChip)]);
    picked.forEach(item => waiting.current.add(item.id));
    void reconcile();
  }, [reconcile]);

  /** A file the owner picked in «Файлы» on the server: it is already on disk, so it is only named in the message. */
  const addServerFile = useCallback(async (path: string, name: string, size: number) => {
    try {
      const absolute = (await fm.absolutePath(path)).path;
      setItems(list => list.some(item => item.path === absolute) ? list : [...list, {id: `server:${path}`, name, size, mime: '', state: 'done', sent: size, path: absolute, error: null, fromServer: true}]);
    } catch {onError('Не удалось найти файл на сервере');}
  }, [onError]);

  /** A file that is already on the server at an absolute path (the long text the composer turned into a file, A29): only named in the message. */
  const addAbsolute = useCallback((path: string, name: string, size: number) => {
    setItems(list => list.some(item => item.path === path) ? list : [...list, {id: `server:${path}`, name, size, mime: 'text/plain', state: 'done', sent: size, path, error: null, fromServer: true}]);
  }, []);

  const retry = useCallback((id: string) => {
    waiting.current.add(id); setItems(list => list.map(item => item.id === id ? {...item, state: 'uploading', sent: 0, error: null} : item));
    void files.retry(id).then(() => reconcile(), () => {waiting.current.delete(id); setItems(list => list.map(item => item.id === id ? {...item, state: 'failed', error: 'Не удалось повторить. Уберите файл и выберите заново.', retryable: false} : item));});
  }, [reconcile]);
  const remove = useCallback((id: string) => {
    const item = itemsRef.current.find(entry => entry.id === id);
    waiting.current.delete(id); setItems(list => list.filter(entry => entry.id !== id));
    if (item && !item.fromServer) void (item.state === 'uploading' ? files.cancel(id) : Promise.resolve()).then(() => files.forget([id])).catch(() => {});
  }, []);
  const clear = useCallback(() => {
    const done = itemsRef.current.filter(item => !item.fromServer).map(item => item.id);
    waiting.current.clear(); setItems([]); if (done.length) void files.forget(done).catch(() => {});
  }, []);
  return {items, add, addPicked, adopt, addServerFile, addAbsolute, retry, remove, clear};
}
