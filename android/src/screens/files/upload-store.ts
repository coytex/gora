import {useEffect, useState} from 'react';
import {invalidate} from '../../api';
import {files, type Upload} from '../../gora/files';

/**
 * The uploads the native queue reports, kept for the session: the card inside a folder, the strip on «Файлы» (D22) and the sheet «Загрузки и задачи»
 * (D27) all read the same map. Rows that were already finished when the app started are hidden at once; `finishedAt` is when a row was seen to
 * finish (the strip stays for an hour after that).
 */
export const finishedAt = new Map<string, number>();
export const uploadMap = new Map<string, Upload>(), uploadListeners = new Set<() => void>(), hiddenUploads = new Set<string>();
let uploadSub: (() => void) | null = null;
export const emitUploads = () => uploadListeners.forEach(listener => listener());
function applyUpload(upload: Upload) {
  const before = uploadMap.get(upload.id);
  uploadMap.set(upload.id, upload);
  if (upload.state === 'done' && before?.state !== 'done' && !finishedAt.has(upload.id)) finishedAt.set(upload.id, Date.now());
  if (upload.state === 'done' && before && before.state !== 'done') invalidate('files');
  emitUploads();
}
export const syncUploads = () => files.uploads().then(list => {
  for (const upload of list) {if (!uploadMap.has(upload.id) && (upload.state === 'done' || upload.state === 'cancelled')) hiddenUploads.add(upload.id); applyUpload(upload);}
}).catch(() => {});
export function useUploads() {
  const [, force] = useState(0);
  useEffect(() => {
    const listener = () => force(n => n + 1);
    uploadListeners.add(listener);
    if (uploadListeners.size === 1) uploadSub = files.onUpload(applyUpload);
    void syncUploads();
    return () => {uploadListeners.delete(listener); if (!uploadListeners.size) {uploadSub?.(); uploadSub = null;}};
  }, []);
  return [...uploadMap.values()].filter(upload => !hiddenUploads.has(upload.id));
}

export const hideUploads = (ids: string[]) => {ids.forEach(id => hiddenUploads.add(id)); emitUploads(); void files.forget(ids).catch(() => {});};
export const percentOf = (row: {size: number; sent: number}) => row.size > 0 ? Math.min(100, Math.round(row.sent / row.size * 100)) : 0;
