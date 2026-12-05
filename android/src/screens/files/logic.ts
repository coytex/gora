/**
 * 2.0.0-beta.38 «Файлы»: the pure parts of the phone file manager (selection, breadcrumbs, upload rows, rights, filters,
 * conflicts, storage). No React Native imports, so the screens' rules are tested directly.
 */
import {count} from '../../format';

export type Entry = {name: string; path: string; kind: 'dir' | 'file'; size: number; mtimeMs: number; mime: string | null};

/**
 * What the selection bar / the «Ещё» sheet act on. The row ⋯ menu's `target` counts only while nothing is selected:
 * before beta.38 a dismissed row menu left its target set and «Удалить»/«Поделиться» in the selection bar hit that old row.
 */
export function chosenEntries<T extends {path: string}>(input: {selected: ReadonlySet<string>; target: T | null; entries: readonly T[]}): T[] {
  if (input.selected.size) return input.entries.filter(entry => input.selected.has(entry.path));
  return input.target ? [input.target] : [];
}

/** `workspaces/a/b` → [{Проекты, workspaces}, {a, workspaces/a}, {b, workspaces/a/b}]. */
export function crumbsOf(path: string, rootLabel: (id: string) => string): {label: string; path: string}[] {
  const parts = path.split('/').filter(Boolean);
  return parts.map((part, index) => ({label: index === 0 ? rootLabel(part) : part, path: parts.slice(0, index + 1).join('/')}));
}
/**
 * A breadcrumb tap: how many screens to pop when that folder is already below in the stack (`trail` = the folder screens under
 * this one, oldest first), or `null` to open it as a new screen (the folder was reached from «Помеченные», a search, …).
 */
export function crumbPops(trail: readonly string[], current: string, target: string): number | null {
  if (target === current) return 0;
  const at = trail.lastIndexOf(target);
  return at < 0 ? null : trail.length - at;
}

/* ───── uploads ───── */
export type UploadLike = {id: string; name: string; dir: string; size: number; sent: number; state: string; error?: string | null; relativeDir?: string | null};
export type UploadRow = {key: string; name: string; dir: string; folder: boolean; ids: string[]; count: number; done: number; failed: number; size: number; sent: number; busy: boolean; state: string; error: string | null};
const BUSY = new Set(['queued', 'hashing', 'uploading', 'publishing']);
export const uploadBusy = (state: string) => BUSY.has(state);
/** A folder upload is one row («Фото · 12 из 40»), like the desktop tray; single files stay one row each. */
export function groupUploads(list: readonly UploadLike[]): UploadRow[] {
  const rows = new Map<string, UploadRow>();
  for (const upload of list) {
    const top = upload.relativeDir ? upload.relativeDir.split('/')[0] : '';
    const key = top ? `dir:${upload.dir}/${top}` : `file:${upload.id}`;
    const row = rows.get(key) ?? {key, name: top || upload.name, dir: upload.dir, folder: !!top, ids: [], count: 0, done: 0, failed: 0, size: 0, sent: 0, busy: false, state: upload.state, error: null};
    row.ids.push(upload.id); row.count++;
    if (upload.state === 'done') row.done++;
    if (upload.state === 'failed') {row.failed++; row.error ??= upload.error ?? null;}
    row.size += upload.size; row.sent += upload.state === 'done' ? upload.size : upload.sent;
    if (uploadBusy(upload.state)) row.busy = true;
    rows.set(key, row);
  }
  for (const row of rows.values()) {
    if (!row.folder) continue;
    row.state = row.busy ? 'uploading' : row.failed ? 'failed' : row.done === row.count ? 'done' : 'cancelled';
  }
  return [...rows.values()];
}

/* ───── rights ───── */
const BITS = ['r', 'w', 'x'] as const;
/** 0o755 → «rwxr-xr-x». */
export function modeText(mode: number): string {
  let out = '';
  for (let shift = 6; shift >= 0; shift -= 3) for (let bit = 0; bit < 3; bit++) out += mode & (4 >> bit) << shift ? BITS[bit] : '-';
  return out;
}
export const modeOctal = (mode: number) => (mode & 0o777).toString(8).padStart(3, '0');
/** Recursive chmod: files inside a folder get its rights without «запуск» (as the desktop does), so 755 → 644 for files. */
export const filesModeOf = (mode: number) => mode & 0o666;
/** «755» / «0644» → number, or null when it is not three octal digits. */
export function parseMode(text: string): number | null {
  const clean = text.trim().replace(/^0(?=[0-7]{3}$)/u, '');
  return /^[0-7]{3}$/u.test(clean) ? parseInt(clean, 8) : null;
}
export function toggleBit(mode: number, who: 0 | 1 | 2, bit: 0 | 1 | 2): number {return mode ^ ((4 >> bit) << (6 - who * 3));}

/* ───── search filters ───── */
export type Category = 'folder' | 'image' | 'video' | 'audio' | 'pdf' | 'document' | 'spreadsheet' | 'presentation' | 'archive' | 'code' | 'text';
export const CATEGORIES: {id: Category; label: string}[] = [
  {id: 'folder', label: 'Папки'}, {id: 'image', label: 'Фото'}, {id: 'video', label: 'Видео'}, {id: 'audio', label: 'Аудио'}, {id: 'pdf', label: 'PDF'},
  {id: 'document', label: 'Документы'}, {id: 'spreadsheet', label: 'Таблицы'}, {id: 'presentation', label: 'Презентации'}, {id: 'archive', label: 'Архивы'},
  {id: 'code', label: 'Код'}, {id: 'text', label: 'Текст'},
];
export type Modified = 'any' | 'day' | 'week' | 'month' | 'year';
export const MODIFIED: {id: Modified; label: string}[] = [{id: 'any', label: 'Когда угодно'}, {id: 'day', label: 'За сутки'}, {id: 'week', label: 'За неделю'}, {id: 'month', label: 'За месяц'}, {id: 'year', label: 'За год'}];
export type SizeBand = 'any' | 'small' | 'medium' | 'large';
export const SIZES: {id: SizeBand; label: string}[] = [{id: 'any', label: 'Любой'}, {id: 'small', label: 'До 1 МБ'}, {id: 'medium', label: '1–100 МБ'}, {id: 'large', label: 'Больше 100 МБ'}];
export type Filters = {categories: Category[]; modified: Modified; size: SizeBand; content: boolean; hidden: boolean};
export const NO_FILTERS: Filters = {categories: [], modified: 'any', size: 'any', content: false, hidden: false};
export const filtersActive = (filters: Filters) => filters.categories.length > 0 || filters.modified !== 'any' || filters.size !== 'any' || filters.content;
const MB = 1024 * 1024, DAY = 86_400_000;
/** The `fileManager.search` input for a query (may be empty when a filter is set) under `path`. */
export function searchInput(query: string, path: string, filters: Filters, now = Date.now()): Record<string, unknown> | null {
  const text = query.trim();
  const named = filters.categories.length || filters.modified !== 'any' || filters.size !== 'any';
  if (!text && !named) return null;
  const input: Record<string, unknown> = {query: text, path, limit: 200};
  if (filters.categories.length === 1 && filters.categories[0] === 'folder') input.kind = 'dir';
  else if (filters.categories.length) input.categories = filters.categories;
  if (filters.size === 'small') input.maxSize = MB;
  if (filters.size === 'medium') {input.minSize = MB; input.maxSize = 100 * MB;}
  if (filters.size === 'large') input.minSize = 100 * MB;
  const back = {day: DAY, week: 7 * DAY, month: 30 * DAY, year: 365 * DAY, any: 0}[filters.modified];
  if (back) input.modifiedAfter = now - back;
  if (filters.hidden) input.showHidden = true;
  return input;
}
/** Content search wants 2–200 characters on one line (the server refuses anything else). */
export const contentQueryOk = (query: string) => {const text = query.trim(); return text.length >= 2 && text.length <= 200 && !/[\r\n]/u.test(text);};

/* ───── move / copy conflicts ───── */
export type ConflictChoice = 'replace' | 'keepBoth' | 'skip';
export const CONFLICT_ACTIONS: {id: ConflictChoice; label: string}[] = [{id: 'replace', label: 'Заменить'}, {id: 'keepBoth', label: 'Оставить оба'}, {id: 'skip', label: 'Пропустить'}];
/** What was done after a move/copy: the server leaves skipped items out of its answer. */
export function conflictDone(kind: 'move' | 'copy', asked: number, done: number): string {
  const verb = kind === 'move' ? 'Перемещено' : 'Скопировано';
  if (done >= asked) return verb;
  if (!done) return 'Ничего не изменилось — всё пропущено';
  return `${verb}: ${done} из ${asked}, остальное пропущено`;
}

/* ───── storage ───── */
export function bigSize(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '';
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let value = bytes, unit = 0;
  while (value >= 1024 && unit < units.length - 1) {value /= 1024; unit++;}
  const digits = unit === 0 || value >= 10 ? 0 : 1;
  return `${value.toFixed(digits).replace('.', ',')} ${units[unit]}`;
}
export type Usage = {total: number; free: number; used: number; roots: {id: string; label: string; files: number | null; bytes: number | null}[]};
export function usageLine(usage: Usage | null | undefined): string {
  if (!usage || !(usage.total > 0)) return '';
  return `Свободно ${bigSize(usage.free)} из ${bigSize(usage.total)}`;
}
export const usagePercent = (usage: Usage) => usage.total > 0 ? Math.min(100, Math.max(0, Math.round(usage.used / usage.total * 100))) : 0;

/* ───── what a file opens as ───── */
const ext = (name: string) => (name.includes('.') ? name.split('.').pop() || '' : '').toLowerCase();
const TEXT_EXT = new Set(['txt', 'log', 'json', 'yaml', 'yml', 'csv', 'tsv', 'xml', 'ini', 'conf', 'cfg', 'toml', 'env', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'sh', 'bash', 'zsh', 'sql', 'css', 'scss', 'less', 'html', 'htm', 'kt', 'kts', 'java', 'go', 'rs', 'c', 'h', 'cpp', 'hpp', 'cs', 'swift', 'rb', 'php', 'pl', 'lua', 'r', 'gradle', 'properties', 'gitignore', 'dockerfile', 'makefile', 'vue', 'svelte', 'srt', 'vtt', 'tex']);
const TEXT_NAMES = /^(dockerfile|makefile|readme|license|changelog|\.?env(\..+)?|\.gitignore|\.editorconfig|\.npmrc|\.prettierrc|\.eslintrc)$/iu;
export const MAX_TEXT_BYTES = 4 * 1024 * 1024;
/** Text the phone can open in the editor (≤ 4 MiB; markdown has its own editor). */
export function isTextFile(entry: Entry): boolean {
  if (entry.kind !== 'file' || entry.size > MAX_TEXT_BYTES) return false;
  const mime = entry.mime || '';
  return /^text\//u.test(mime) || /json|yaml|xml|csv|javascript|typescript|x-sh|toml/u.test(mime) || TEXT_EXT.has(ext(entry.name)) || TEXT_NAMES.test(entry.name);
}
export const isPdf = (entry: Entry) => entry.kind === 'file' && (entry.mime === 'application/pdf' || ext(entry.name) === 'pdf');
/** Archive name for a zip of `entries` (one item: its name; several: «Архив»). */
export function zipName(entries: readonly Pick<Entry, 'name' | 'kind'>[]): string {
  if (entries.length !== 1) return 'Архив.zip';
  const only = entries[0];
  const base = only.kind === 'dir' ? only.name : only.name.replace(/\.[^.]+$/u, '') || only.name;
  return `${base}.zip`;
}
/** Files go out as themselves; anything with a folder in it (or several folders) goes as one zip. */
export const needsZip = (entries: readonly Pick<Entry, 'kind'>[]) => entries.some(entry => entry.kind === 'dir');

/* ───── plain-text editor ───── */
/** Editing stops above 1 MiB on the phone (a TextInput that large is too slow); bigger text files open read-only. */
export const EDIT_LIMIT = 1024 * 1024;
/**
 * The server decodes text as UTF-8, so a Windows-1251 / Latin-1 file arrives with U+FFFD where its bytes were not UTF-8.
 * Saving that text back would rewrite every such character as «�» — the editor keeps these files read-only.
 */
export const lossyText = (text: string) => text.includes('\uFFFD');
/**
 * The editor shows `\n` only; a file written with Windows line endings (most lines `\r\n`) gets them back on save, so a
 * CRLF file stays CRLF. Mixed files are saved with their dominant ending.
 */
export function editorText(text: string): {text: string; eol: '\n' | '\r\n'} {
  const crlf = text.match(/\r\n/gu)?.length ?? 0, lf = text.match(/(?<!\r)\n/gu)?.length ?? 0;
  return {text: text.replace(/\r\n?/gu, '\n'), eol: crlf > lf ? '\r\n' : '\n'};
}
export const fileText = (text: string, eol: '\n' | '\r\n') => eol === '\r\n' ? text.replace(/\n/gu, '\r\n') : text;

/* ───── folder upload ───── */
/** The toast after «Загрузить папку»: how many files, why the list was cut, what the server would not take. */
export function folderUploadText(folder: {name: string; items: unknown[]; truncated: boolean; truncatedBy?: 'limit' | 'depth' | null; skipped?: string[]; skippedCount?: number}, refusedDirs = 0): string {
  const head = folder.items.length ? `Загружается папка «${folder.name}»: ${count(folder.items.length, 'файл', 'файла', 'файлов')}` : `Папка «${folder.name}» создана`;
  const cut = !folder.truncated ? '' : (folder.truncatedBy ?? 'limit') === 'depth' ? ' (глубже 32 уровней папок не взяли)' : ' (только первые 5000 файлов)';
  const skipped = folder.skippedCount ? `. Пропущено — сервер не принимает такие имена: ${(folder.skipped ?? []).slice(0, 3).map(item => `«${item.split('/').pop()}»`).join(', ')}${folder.skippedCount > 3 ? ` и ещё ${folder.skippedCount - 3}` : ''}` : '';
  const refused = refusedDirs ? `. Не созданы пустые папки: ${refusedDirs}` : '';
  return head + cut + skipped + refused;
}

/** A .zip file: its row menu offers «Распаковать» instead of «Сжать в zip». */
export const isZip = (entry: Pick<Entry, 'kind' | 'name' | 'mime'>) => entry.kind === 'file' && (entry.mime === 'application/zip' || /\.zip$/iu.test(entry.name));

/** D26: the row of symbols above the keyboard for code (a phone keyboard hides them), the Tab key last. */
export const CODE_SYMBOLS = ['{', '}', '(', ')', '[', ']', '<', '>', ';', ':', '"', "'", '/', '\\', '\t'] as const;
export const symbolLabel = (symbol: string) => symbol === '\t' ? 'Tab' : symbol;
/** Plain notes and logs do not need the row; everything else is treated as code. */
export const isCodeFile = (name: string) => !/\.(txt|md|markdown|log|csv)$/iu.test(name);
/** [symbol] typed at the cursor (replacing a selection); the cursor lands after it. */
export function insertAt(text: string, selection: {start: number; end: number}, symbol: string): {text: string; cursor: number} {
  const start = Math.max(0, Math.min(selection.start, selection.end, text.length)), end = Math.min(text.length, Math.max(selection.start, selection.end));
  return {text: text.slice(0, start) + symbol + text.slice(end), cursor: start + symbol.length};
}
