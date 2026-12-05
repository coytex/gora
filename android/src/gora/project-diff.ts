/**
 * B13 «Diff файла»: a unified diff (the text of one file from `chats.getParsedDiff` or `changes.getCommitFileDiff`) turned into the rows the page draws:
 * a hunk header, an added line, a removed line, a kept line, and a fold for a long run of unchanged lines. Pure; tested in `__tests__/project-changes.test.ts`.
 */
export type DiffLine = {kind: 'add' | 'del' | 'ctx'; text: string; /** the line number in the new file (none for a removed line) */ no: number | null};
export type DiffRow =
  | {kind: 'hunk'; text: string}
  | (DiffLine & {key: string})
  | {kind: 'fold'; key: string; lines: DiffLine[]};

/** Unchanged runs longer than this are folded to one row «… N строк». */
export const FOLD_OVER = 6;
/** Lines of a folded run that stay visible next to a change. */
const KEEP = 3;
/** A diff longer than this many rows shows the first part and «Показать дальше». */
export const BIG_DIFF = 2000;
export const DIFF_PART = 800;

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export type ParsedHunks = {rows: DiffRow[]; additions: number; deletions: number; hunks: number};

export function parseUnifiedDiff(text: string | null | undefined): ParsedHunks {
  const rows: DiffRow[] = [];
  let additions = 0, deletions = 0, hunks = 0;
  if (!text) return {rows, additions, deletions, hunks};
  const source = text.replace(/\r\n/g, '\n').split('\n');
  let newNo = 0, started = false, serial = 0;
  let run: DiffLine[] = [];
  let sawChange = false;
  const flushRun = (atEnd: boolean) => {
    if (!run.length) return;
    if (run.length > FOLD_OVER) {
      const head = sawChange ? KEEP : 0, tail = atEnd ? 0 : KEEP;
      const keepHead = run.slice(0, head), middle = run.slice(head, run.length - tail), keepTail = tail ? run.slice(run.length - tail) : [];
      for (const line of keepHead) rows.push({...line, key: `r${serial++}`});
      if (middle.length) rows.push({kind: 'fold', key: `f${serial++}`, lines: middle});
      for (const line of keepTail) rows.push({...line, key: `r${serial++}`});
    } else for (const line of run) rows.push({...line, key: `r${serial++}`});
    run = [];
  };
  for (let index = 0; index < source.length; index++) {
    const line = source[index];
    const header = HUNK.exec(line);
    if (header) {
      flushRun(true);
      started = true; hunks++; sawChange = false; newNo = Number(header[2]);
      rows.push({kind: 'hunk', text: line.trim()});
      continue;
    }
    if (!started) continue;
    if (line.startsWith('\\')) continue;                       // «\ No newline at end of file»
    if (line.startsWith('diff --git')) break;
    if (line.startsWith('+')) {flushRun(false); sawChange = true; additions++; rows.push({kind: 'add', text: line.slice(1), no: newNo++, key: `r${serial++}`});}
    else if (line.startsWith('-')) {flushRun(false); sawChange = true; deletions++; rows.push({kind: 'del', text: line.slice(1), no: null, key: `r${serial++}`});}
    else if (line.startsWith(' ') || (line === '' && index < source.length - 1)) run.push({kind: 'ctx', text: line.slice(1), no: newNo++});
  }
  flushRun(true);
  return {rows, additions, deletions, hunks};
}

/** A file that is not in the diff yet (a new, untracked one): every line of it is an added line. */
export function diffOfNewFile(content: string): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (!lines.length) return '';
  return [`@@ -0,0 +1,${lines.length} @@`, ...lines.map(line => `+${line}`)].join('\n');
}

/** Rows of a diff to draw now: unfolded runs expand, a diff past BIG_DIFF is cut at `parts × DIFF_PART` rows. */
export function visibleRows(rows: DiffRow[], expanded: ReadonlySet<string>, parts: number): {rows: DiffRow[]; more: boolean; total: number} {
  const flat: DiffRow[] = [];
  for (const row of rows) {
    if (row.kind === 'fold' && expanded.has(row.key)) for (const [index, line] of row.lines.entries()) flat.push({...line, key: `${row.key}.${index}`});
    else flat.push(row);
  }
  if (flat.length <= BIG_DIFF) return {rows: flat, more: false, total: flat.length};
  const limit = Math.min(flat.length, parts * DIFF_PART);
  return {rows: flat.slice(0, limit), more: limit < flat.length, total: flat.length};
}

/** The width of the line-number column: enough digits for the biggest number of the diff (up to 5), never wider. */
export function numberDigits(rows: DiffRow[]): number {
  let biggest = 0;
  for (const row of rows) if (row.kind !== 'hunk' && row.kind !== 'fold' && row.no && row.no > biggest) biggest = row.no;
  return Math.min(5, Math.max(2, String(biggest).length));
}
