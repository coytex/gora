import {plural} from '../../format';
import type {FileJob} from '../../gora/files';
import {groupUploads, uploadBusy, type UploadLike} from './logic';

/** D22 strip and D27 sheet: uploads of the native queue and the server's jobs (zip, unzip) as one list of rows with words. */
const HOUR = 3_600_000;
const pct = (row: {size: number; sent: number}) => row.size > 0 ? Math.min(100, Math.round(row.sent / row.size * 100)) : 0;
const files = (n: number) => `${n} ${plural(n, 'файл', 'файла', 'файлов')}`;
export const jobBusy = (job: Pick<FileJob, 'state'>) => job.state === 'queued' || job.state === 'running';
/** The folder a finished job's «Открыть» leads to: the unpacked folder itself, or the folder that holds the archive. */
export const jobFolder = (job: FileJob): string | null => {
  const made = job.result?.path;
  if (made) return job.result?.kind === 'dir' ? made : made.includes('/') ? made.slice(0, made.lastIndexOf('/')) : made;
  return job.target || null;
};
/** Jobs the owner hid from the sheet (a failed or finished one); the list is the phone's, the server keeps its own. */
export const hiddenJobs = new Set<string>();
const jobPercent = (job: FileJob) => job.total && job.total > 0 ? Math.max(0, Math.min(100, Math.round((job.done ?? 0) / job.total * 100))) : null;
/** «Не удалось сжать: нет места»: the reason in words (the server's own Russian text, or the known words). */
export const jobFailure = (job: Pick<FileJob, 'error'>, kind: string) => `Не удалось ${kind === 'extract' ? 'распаковать' : 'сжать'}: ${errorWord(job.error)}`;

export type Strip = {text: string; retry: boolean};
/**
 * The line under the header of «Файлы»: «Загрузка 2 файла · 63 %» while something goes, «Не загружено: 1» with «Повторить» while something failed,
 * «Загружено: 3» for an hour after the last one finished. Nothing at all otherwise.
 */
export function stripOf(uploads: readonly (UploadLike & {finishedAt?: number})[], jobs: readonly FileJob[] = [], now = Date.now()): Strip | null {
  const busy = uploads.filter(item => uploadBusy(item.state)), failed = uploads.filter(item => item.state === 'failed');
  const running = jobs.filter(jobBusy);
  if (busy.length) {
    const total = busy.reduce((sum, item) => sum + item.size, 0), sent = busy.reduce((sum, item) => sum + item.sent, 0);
    return {text: `Загрузка ${files(busy.length)} · ${pct({size: total, sent})} %`, retry: false};
  }
  if (running.length) return {text: running[0].kind === 'extract' ? 'Распаковываем…' : 'Сжимаем…', retry: false};
  if (failed.length) return {text: `Не загружено: ${failed.length}`, retry: true};
  const fresh = uploads.filter(item => item.state === 'done' && item.finishedAt !== undefined && now - item.finishedAt < HOUR);
  return fresh.length ? {text: `Загружено: ${fresh.length}`, retry: false} : null;
}

export type TransferRow = {key: string; kind: 'upload' | 'folder' | 'archive' | 'unpack'; name: string; status: string; progress: number | null; action: 'cancel' | 'retry' | null; finished: boolean; ids: string[]; target?: string; job?: FileJob};
const STATE: Record<string, string> = {queued: 'Ожидает сети', hashing: 'Готовим', publishing: 'Публикуем', done: 'Готово', cancelled: 'Отменено'};
const UPLOAD_ERRORS: Record<string, string> = {UPLOAD_INTERRUPTED: 'прервано', NO_SPACE: 'нет места', FILE_SOURCE_UNAVAILABLE: 'файл недоступен', FILE_CHANGED: 'файл изменился'};
export const errorWord = (error: string | null | undefined) => error ? (UPLOAD_ERRORS[error] ?? (/[А-Яа-яЁё]/u.test(error) ? error.toLowerCase() : 'не удалось')) : 'не удалось';

export function transferRows(uploads: readonly UploadLike[], jobs: readonly FileJob[] = []): TransferRow[] {
  const rows: TransferRow[] = groupUploads(uploads).map(row => {
    const state = row.state, busy = row.busy;
    const status = row.folder
      ? (busy ? `Загрузка ${row.done} из ${row.count} · ${pct(row)} %` : row.failed ? `Ошибка: ${errorWord(row.error)}` : `Готово · ${row.count}`)
      : state === 'uploading' ? `Загрузка ${pct(row)} %` : state === 'failed' ? `Ошибка: ${errorWord(row.error)}` : STATE[state] ?? 'Готово';
    return {key: row.key, kind: row.folder ? 'folder' : 'upload', name: row.folder ? `Папка ${row.name}` : row.count > 1 ? files(row.count) : row.name, status, progress: busy ? pct(row) : null,
      action: busy ? 'cancel' : row.failed || state === 'failed' ? 'retry' : null, finished: !busy && !row.failed && state !== 'failed', ids: row.ids, target: row.dir || undefined};
  });
  for (const job of jobs) {
    if (hiddenJobs.has(job.id)) continue;
    const name = job.title || (job.kind === 'extract' ? 'Архив' : 'Архив.zip'), unpack = job.kind === 'extract', failed = job.state === 'failed';
    rows.push({key: `job:${job.id}`, kind: unpack ? 'unpack' : 'archive', name, job,
      status: jobBusy(job) ? `${unpack ? 'Распаковываем' : 'Сжимаем'}${jobPercent(job) !== null ? ` · ${jobPercent(job)} %` : '…'}` : job.state === 'done' ? 'Готово' : job.state === 'cancelled' ? 'Отменено' : `Ошибка: ${errorWord(job.error)}`,
      progress: jobBusy(job) ? jobPercent(job) : null, action: jobBusy(job) ? 'cancel' : failed ? 'retry' : null,
      // A failed job is finished too: it can be hidden (and retried from its row).
      finished: job.state === 'done' || job.state === 'cancelled' || failed, ids: [job.id], target: jobFolder(job) ?? undefined});
  }
  return rows;
}
/** Whether the sheet has anything to show: something running, failed or finished (it opens for errors and finished rows, never empty by itself). */
export const hasTransfers = (rows: readonly TransferRow[]) => rows.length > 0;
export const finishedKeys = (rows: readonly TransferRow[]) => rows.filter(row => row.finished).flatMap(row => row.ids);
/** Hiding finished rows: the uploads leave the phone's queue, the jobs go into the hidden set. */
export const finishedJobIds = (rows: readonly TransferRow[]) => rows.filter(row => row.finished && row.job).map(row => row.job!.id);
