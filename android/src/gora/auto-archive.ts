import {call} from '../native';
import {plural} from '../format';
import {callOptional} from './capabilities';

/**
 * The server's auto-archive of finished chats (`kanban.autoArchive` / `kanban.setAutoArchive`). It is ONE setting of the whole server, not
 * per project (the desktop board shows it as a chip). A server without the procedures gives `null` and the screen shows no switch.
 */
export const AUTO_ARCHIVE_DAYS = [1, 3, 7, 14, 30] as const;
export const DEFAULT_AUTO_ARCHIVE_DAYS = 7;
export type AutoArchiveStatus = {days: number | null; upcoming: {count: number; at: number} | null};

export const daysText = (days: number) => `${days} ${plural(days, 'день', 'дня', 'дней')}`;
export const ARCHIVE_TITLE = 'Архивировать завершённые чаты';
/** «Архивировать завершённые чаты через 7 дней» while on, the plain sentence while off. */
export const archiveTitle = (days: number | null) => days === null ? ARCHIVE_TITLE : `${ARCHIVE_TITLE} через ${daysText(days)}`;
export const ARCHIVE_HINT = 'Для всех проектов. Закреплённые чаты остаются.';
/** The quiet extra line while on: what goes next. */
export function archiveLine(status: AutoArchiveStatus | null, now = Date.now()): string {
  if (!status || status.days === null) return ARCHIVE_HINT;
  const next = status.upcoming;
  if (!next || next.count <= 0) return ARCHIVE_HINT;
  const left = next.at - now, hours = Math.ceil(left / 3_600_000);
  const when = left <= 3_600_000 ? 'скоро' : hours < 48 ? `через ${hours} ч` : `через ${daysText(Math.ceil(left / 86_400_000))}`;
  return `${ARCHIVE_HINT} Ещё ${next.count} уйдут в архив ${when}.`;
}

const asStatus = (value: unknown): AutoArchiveStatus | null => {
  const row = value as {days?: unknown; upcoming?: {count?: unknown; at?: unknown} | null} | null;
  if (!row || typeof row !== 'object' || !('days' in row) || !(row.days === null || typeof row.days === 'number')) return null;
  const up = row.upcoming;
  return {days: row.days as number | null, upcoming: up && typeof up.count === 'number' && typeof up.at === 'number' ? {count: up.count, at: up.at} : null};
};

export const autoArchiveApi = {
  get: async (): Promise<AutoArchiveStatus | null> => {
    const result = await callOptional(call, 'kanban.autoArchive', {}, false);
    return result.ok ? asStatus(result.value) : null;
  },
  set: async (days: number | null): Promise<{ok: true; days: number | null} | {ok: false; missing: boolean}> => {
    const result = await callOptional(call, 'kanban.setAutoArchive', {days});
    if (!result.ok) return {ok: false, missing: result.missing};
    const value = (result.value as {days?: unknown} | null)?.days;
    return {ok: true, days: value === null || typeof value === 'number' ? value : days};
  },
};
