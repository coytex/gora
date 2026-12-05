/**
 * «Пространства» (2.0.0-beta.20): pure helpers for the Notes-style section — dates and groups of the notes list, the row preview,
 * the editor's document (first line = title) with inline `gora-asset://` images, and the formatting toolbar's markdown edits.
 * Everything here round-trips: an untouched document serialises back to exactly the title and markdown it came from.
 */
export type Space = {id: string; name: string; description?: string | null};
export type Folder = {id: string; name: string; parentId: string | null; spaceId?: string | null; icon?: string | null; revision?: number; position?: number | null};
export type NoteSummary = {
  id: string; title: string; folderId: string | null; spaceId: string; revision: number;
  isPinned?: boolean | number | null; updatedAt?: string | number | null; createdAt?: string | number | null; snippet?: string | null;
};
export type Note = NoteSummary & {contentMarkdown?: string | null; legacyConflict?: boolean; aiCanEdit?: boolean | number | null};

/** Server timestamps arrive as ISO strings (drizzle Date) or as epoch seconds/milliseconds. */
export function toMs(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  const parsed = /^\d+$/.test(value) ? toMs(Number(value)) : Date.parse(value);
  return parsed === null || Number.isNaN(parsed) ? null : parsed;
}
export const noteTime = (note: NoteSummary) => toMs(note.updatedAt) ?? toMs(note.createdAt) ?? 0;
export const isPinned = (note: NoteSummary) => note.isPinned === true || note.isPinned === 1;

const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const MONTHS_SHORT = ['янв.', 'февр.', 'мар.', 'апр.', 'мая', 'июн.', 'июл.', 'авг.', 'сент.', 'окт.', 'нояб.', 'дек.'];
const WEEKDAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const dayStart = (ms: number) => {const date = new Date(ms); date.setHours(0, 0, 0, 0); return date.getTime();};
/** Whole calendar days between `ms` and `now` (0 today, 1 yesterday). */
export function daysAgo(ms: number, now = Date.now()): number {return Math.round((dayStart(now) - dayStart(ms)) / 86_400_000);}

export type NoteGroup = {key: string; title: string; notes: NoteSummary[]};
/** Pinned first, then Сегодня / Вчера / Последние 7 дней / Последние 30 дней / months (with the year when it isn't this one). */
export function groupNotes(notes: NoteSummary[], now = Date.now()): NoteGroup[] {
  const groups: NoteGroup[] = [];
  const add = (key: string, title: string, note: NoteSummary) => {
    const last = groups[groups.length - 1];
    if (last?.key === key) last.notes.push(note); else groups.push({key, title, notes: [note]});
  };
  const sorted = [...notes].sort((a, b) => noteTime(b) - noteTime(a));
  for (const note of sorted) if (isPinned(note)) add('pinned', 'Закреплённые', note);
  const year = new Date(now).getFullYear();
  for (const note of sorted) {
    if (isPinned(note)) continue;
    const ms = noteTime(note), days = daysAgo(ms, now);
    if (days <= 0) add('today', 'Сегодня', note);
    else if (days === 1) add('yesterday', 'Вчера', note);
    else if (days < 7) add('week', 'Последние 7 дней', note);
    else if (days < 30) add('month', 'Последние 30 дней', note);
    else {const date = new Date(ms); add(`m${date.getFullYear()}-${date.getMonth()}`, date.getFullYear() === year ? MONTHS[date.getMonth()] : `${MONTHS[date.getMonth()]} ${date.getFullYear()}`, note);}
  }
  return groups;
}

/** The date in a row: time today, «Вчера», a weekday this week, else «12 окт.» (with the year when it isn't this one). */
export function rowDate(ms: number, now = Date.now()): string {
  if (!ms) return '';
  const date = new Date(ms), days = daysAgo(ms, now);
  if (days <= 0) return `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (days === 1) return 'Вчера';
  if (days < 7) return WEEKDAYS[date.getDay()];
  return `${date.getDate()} ${MONTHS_SHORT[date.getMonth()]}${date.getFullYear() === new Date(now).getFullYear() ? '' : ` ${date.getFullYear()}`}`;
}

/** The first line of text under a note's title, without markdown marks; `''` when there is none. */
export function previewText(snippet: string | null | undefined, title = ''): string {
  let text = (snippet || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/gmu, '')
    .replace(/[*_~`]+/gu, '')
    .replace(/\s+/gu, ' ').trim();
  const head = title.trim();
  if (head && text.toLowerCase().startsWith(head.toLowerCase())) text = text.slice(head.length).replace(/^[\s:.,—-]+/u, '');
  return text;
}

/* ───────────── The document: first line = title ───────────── */
export const composeDoc = (title: string, body: string) => body ? `${title}\n${body}` : title;
export const cleanTitle = (line: string) => line.replace(/^#{1,6}\s+/u, '').trim();
/**
 * Splits the editor text back into the server's title and markdown. When the first line is still the one the note opened with,
 * the stored title is kept byte for byte (no trimming of a desktop title by accident).
 */
export function splitDoc(text: string, baseline?: {line: string; title: string}): {title: string; body: string} {
  const index = text.indexOf('\n');
  const line = index < 0 ? text : text.slice(0, index), body = index < 0 ? '' : text.slice(index + 1);
  return {title: baseline && line === baseline.line ? baseline.title : cleanTitle(line), body};
}

export const IMAGE_LINE = /^!\[([^\]\n]*)\]\(gora-asset:\/\/([A-Za-z0-9_-]+)\)$/u;
export type Block = {kind: 'text'; text: string; tail?: boolean} | {kind: 'image'; line: string; id: string; alt: string};
/** Text runs between inline images; the first block is always text (it holds the title) and an image never ends the list. */
export function toBlocks(doc: string): Block[] {
  const blocks: Block[] = [];
  let run: string[] | null = null;
  for (const line of doc.split('\n')) {
    const image = IMAGE_LINE.exec(line.trim());
    if (image && blocks.length + (run ? 1 : 0) > 0) {
      if (run) {blocks.push({kind: 'text', text: run.join('\n')}); run = null;}
      blocks.push({kind: 'image', line, id: image[2], alt: image[1]});
    } else (run ??= []).push(line);
  }
  if (run) blocks.push({kind: 'text', text: run.join('\n')});
  if (blocks[blocks.length - 1]?.kind === 'image') blocks.push({kind: 'text', text: '', tail: true});
  return blocks;
}
export function fromBlocks(blocks: Block[]): string {
  return blocks.filter(block => !(block.kind === 'text' && block.tail && !block.text)).map(block => block.kind === 'text' ? block.text : block.line).join('\n');
}
export const imageIds = (doc: string) => doc.split('\n').map(line => IMAGE_LINE.exec(line.trim())?.[2]).filter((id): id is string => !!id);

/* ───────────── Toolbar edits ───────────── */
export type Selection = {start: number; end: number};
export type Edit = {text: string; selection: Selection};
const LINE_MARK = /^(?:#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/u;

function lineRange(text: string, selection: Selection) {
  const from = text.lastIndexOf('\n', Math.max(0, selection.start - 1)) + 1;
  const next = text.indexOf('\n', selection.end);
  return {from: selection.start === 0 ? 0 : from, to: next < 0 ? text.length : next};
}

/**
 * Heading («## »), list («- ») and checklist («- [ ] ») on every selected line. The same mark again takes it off; the checklist
 * button ticks an open box and unticks a done one. The caret stays on the same character of text.
 */
export function toggleLine(text: string, selection: Selection, kind: 'heading' | 'list' | 'check'): Edit {
  const {from, to} = lineRange(text, selection);
  let shift = 0, first = 0;
  const lines = text.slice(from, to).split('\n').map((line, index) => {
    const mark = LINE_MARK.exec(line)?.[0] ?? '', rest = line.slice(mark.length);
    let next: string;
    if (kind === 'heading') next = /^#{1,6}\s/u.test(mark) ? rest : `## ${rest}`;
    else if (kind === 'list') next = /^[-*+]\s+$/u.test(mark) ? rest : `- ${rest}`;
    else if (/^[-*+]\s+\[ \]\s+$/u.test(mark)) next = `- [x] ${rest}`;
    else if (/^[-*+]\s+\[[xX]\]\s+$/u.test(mark)) next = `- [ ] ${rest}`;
    else next = `- [ ] ${rest}`;
    if (index === 0) first = next.length - line.length;
    shift += next.length - line.length;
    return next;
  });
  return {text: text.slice(0, from) + lines.join('\n') + text.slice(to), selection: {start: Math.max(from, selection.start + first), end: Math.max(from, selection.end + shift)}};
}

/** «Ж», «К», «З»: wraps the selection in `mark` (`**`, `*`, `~~`) or takes the wrapping off; with no selection it opens an empty pair at the caret. */
export function toggleWrap(text: string, selection: Selection, mark: string): Edit {
  const {start, end} = selection, n = mark.length;
  if (text.slice(start - n, start) === mark && text.slice(end, end + n) === mark) return {text: text.slice(0, start - n) + text.slice(start, end) + text.slice(end + n), selection: {start: start - n, end: end - n}};
  const inner = text.slice(start, end);
  if (inner.length > n * 2 && inner.startsWith(mark) && inner.endsWith(mark)) return {text: text.slice(0, start) + inner.slice(n, -n) + text.slice(end), selection: {start, end: end - n * 2}};
  return {text: `${text.slice(0, start)}${mark}${inner}${mark}${text.slice(end)}`, selection: {start: start + n, end: end + n}};
}
export const toggleBold = (text: string, selection: Selection): Edit => toggleWrap(text, selection, '**');
/** The ready markdown of a link, put at the selection. */
export function insertLink(text: string, selection: Selection, label: string, url: string): Edit {
  const piece = `[${label.trim() || url}](${url.trim()})`;
  return {text: text.slice(0, selection.start) + piece + text.slice(selection.end), selection: {start: selection.start + piece.length, end: selection.start + piece.length}};
}

/**
 * Enter at the end of a list or checklist item continues the list (a new «- » / «- [ ] » / «2. »); Enter on an empty item ends it.
 * Returns null when the change isn't a single typed newline after a list line.
 */
export function continueList(before: string, after: string): Edit | null {
  if (after.length !== before.length + 1) return null;
  let at = 0;
  while (at < before.length && before[at] === after[at]) at++;
  if (after[at] !== '\n' || after.slice(at + 1) !== before.slice(at)) return null;
  const lineStart = before.lastIndexOf('\n', at - 1) + 1, line = before.slice(lineStart, at);
  const mark = /^(\s*)(?:([-*+])\s+\[[ xX]\]\s+|([-*+])\s+|(\d+)([.)])\s+)/u.exec(line);
  if (!mark) return null;
  if (line.length === mark[0].length) return {text: before.slice(0, lineStart) + before.slice(at), selection: {start: lineStart, end: lineStart}};
  const next = mark[2] ? `${mark[1]}${mark[2]} [ ] ` : mark[3] ? `${mark[1]}${mark[3]} ` : `${mark[1]}${Number(mark[4]) + 1}${mark[5]} `;
  const text = after.slice(0, at + 1) + next + after.slice(at + 1), caret = at + 1 + next.length;
  return {text, selection: {start: caret, end: caret}};
}

/** How a line of the editor is drawn (the text itself never changes): the title, headings, ticked checklist items. */
export function lineStyleOf(line: string, isTitle: boolean): 'title' | 'h1' | 'h2' | 'done' | 'plain' {
  if (isTitle) return 'title';
  if (/^#\s/u.test(line)) return 'h1';
  if (/^#{2,6}\s/u.test(line)) return 'h2';
  if (/^\s*[-*+]\s+\[[xX]\]\s/u.test(line)) return 'done';
  return 'plain';
}

export const isConflict = (code: string, message: string) => /REVISION_CONFLICT|DIRTY_DRAFT_CONFLICT|CONFLICT|изменили на другом устройстве|изменена на другом устройстве/iu.test(`${code} ${message}`);

/**
 * D-03 / B-09 / C-26: does this failure say «another device saved first»? Reads every place the answer may be: the contract code of the
 * native bridge (`CONFLICT` = tRPC `data.code`), a tRPC error object (`data.code`, `shape.data.code`, `cause`) and the legacy message of an
 * old server (`REVISION_CONFLICT…` thrown as a plain Error, or the Russian text). The old server's plain Error reaches the phone as
 * `INTERNAL_SERVER_ERROR` without its text, so a caller must also compare revisions (see NoteScreen) before calling it «server error».
 */
export function conflictOf(failure: unknown): boolean {
  const seen: unknown[] = [];
  const parts: string[] = [];
  const read = (value: unknown, depth: number) => {
    if (!value || typeof value !== 'object' || depth > 3 || seen.includes(value)) return;
    seen.push(value);
    const item = value as {code?: unknown; message?: unknown; data?: unknown; shape?: unknown; cause?: unknown; detail?: unknown};
    for (const field of [item.code, item.message, item.detail]) if (typeof field === 'string') parts.push(field);
    read(item.data, depth + 1); read(item.shape, depth + 1); read(item.cause, depth + 1);
  };
  if (typeof failure === 'string') parts.push(failure); else read(failure, 0);
  return isConflict(parts.join(' '), '');
}
const OFFLINE_FAILURES = ['NETWORK_UNCERTAIN', 'STREAM_CLOSED', 'TUNNEL_CLOSED', 'CONNECTION_KEY_OR_STORAGE_FAILED'];
export type SaveFailure = 'conflict' | 'offline' | 'server';
/** What a failed save means: another device saved (stop and ask), no link (keep trying, slowly), or the server refused (a few tries, then the owner decides). */
export function saveFailureKind(failure: unknown, code: string): SaveFailure {
  if (conflictOf(failure)) return 'conflict';
  return OFFLINE_FAILURES.includes(code) ? 'offline' : 'server';
}
/** Wait before the n-th automatic retry (n from 1): 5 s, 10 s, 20 s, 40 s, then a minute. */
export const retryDelay = (attempt: number) => Math.min(60000, 5000 * 2 ** Math.max(0, attempt - 1));
/** A server refusal is retried by itself this many times; after that «Повторить» is the owner's. */
export const SERVER_RETRIES = 2;
