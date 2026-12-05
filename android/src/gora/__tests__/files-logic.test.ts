import {CATEGORIES, EDIT_LIMIT, NO_FILTERS, bigSize, filesModeOf, folderUploadText, lossyText, chosenEntries, conflictDone, contentQueryOk, crumbPops, crumbsOf, editorText, fileText, filtersActive, groupUploads, isPdf, isTextFile,
  modeOctal, modeText, needsZip, parseMode, searchInput, toggleBit, usageLine, usagePercent, zipName} from '../../screens/files/logic';

const file = (name: string, extra: Partial<{size: number; mime: string | null; kind: 'dir' | 'file'}> = {}) => ({name, path: `library/${name}`, kind: extra.kind ?? 'file' as const, size: extra.size ?? 10, mtimeMs: 1, mime: extra.mime ?? null});

describe('«Файлы» 2.0.0-beta.38: the selection bar never acts on a stale row', () => {
  const a = file('a.txt'), b = file('b.txt'), c = file('c.txt');
  it('a row whose ⋯ menu was opened and dismissed does not count once something is selected (the beta.37 bug)', () => {
    expect(chosenEntries({selected: new Set([b.path, c.path]), target: a, entries: [a, b, c]})).toEqual([b, c]);
  });
  it('without a selection the row menu acts on its own row, and on nothing when there is none', () => {
    expect(chosenEntries({selected: new Set(), target: a, entries: [a, b]})).toEqual([a]);
    expect(chosenEntries({selected: new Set(), target: null, entries: [a, b]})).toEqual([]);
  });
});

describe('breadcrumbs', () => {
  const label = (id: string) => ({workspaces: 'Проекты', library: 'Библиотека'}[id] ?? id);
  it('every level is a crumb with its own path', () => {
    expect(crumbsOf('workspaces/site/src', label)).toEqual([{label: 'Проекты', path: 'workspaces'}, {label: 'site', path: 'workspaces/site'}, {label: 'src', path: 'workspaces/site/src'}]);
  });
  it('an ancestor in the stack is reached by popping, one reached another way opens anew', () => {
    const trail = ['workspaces', 'workspaces/site'];
    expect(crumbPops(trail, 'workspaces/site/src', 'workspaces')).toBe(2);
    expect(crumbPops(trail, 'workspaces/site/src', 'workspaces/site')).toBe(1);
    expect(crumbPops(trail, 'workspaces/site/src', 'workspaces/site/src')).toBe(0);
    expect(crumbPops([], 'workspaces/site/src', 'workspaces')).toBeNull();
  });
});

describe('upload rows', () => {
  it('a folder upload is one row with counts; single files stay rows of their own', () => {
    const rows = groupUploads([
      {id: '1', name: 'a.jpg', dir: 'library', size: 100, sent: 100, state: 'done', relativeDir: 'Фото'},
      {id: '2', name: 'b.jpg', dir: 'library', size: 100, sent: 50, state: 'uploading', relativeDir: 'Фото/2024'},
      {id: '3', name: 'c.jpg', dir: 'library', size: 100, sent: 0, state: 'failed', error: 'UPLOAD_INTERRUPTED', relativeDir: 'Фото'},
      {id: '4', name: 'doc.pdf', dir: 'library', size: 10, sent: 0, state: 'queued'},
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({name: 'Фото', folder: true, count: 3, done: 1, failed: 1, busy: true, size: 300, sent: 150, ids: ['1', '2', '3'], error: 'UPLOAD_INTERRUPTED', state: 'uploading'});
    expect(rows[1]).toMatchObject({name: 'doc.pdf', folder: false, count: 1, busy: true});
  });
  it('a finished folder with failures is «failed», a clean one «done»', () => {
    expect(groupUploads([{id: '1', name: 'a', dir: 'd', size: 1, sent: 1, state: 'failed', relativeDir: 'X'}])[0].state).toBe('failed');
    expect(groupUploads([{id: '1', name: 'a', dir: 'd', size: 1, sent: 1, state: 'done', relativeDir: 'X'}])[0].state).toBe('done');
  });
});

describe('rights', () => {
  it('formats and parses modes', () => {
    expect(modeText(0o755)).toBe('rwxr-xr-x');
    expect(modeText(0o640)).toBe('rw-r-----');
    expect(modeOctal(0o644)).toBe('644');
    expect(parseMode('0755')).toBe(0o755);
    expect(parseMode('9')).toBeNull();
  });
  it('toggles one bit for owner / group / others', () => {
    expect(toggleBit(0o644, 0, 2)).toBe(0o744);
    expect(toggleBit(0o644, 1, 1)).toBe(0o664);
    expect(toggleBit(0o644, 2, 0)).toBe(0o640);
  });
});

describe('search filters', () => {
  const now = 1_000_000_000_000;
  it('no query and no filter: no search', () => {
    expect(searchInput('  ', 'library', NO_FILTERS, now)).toBeNull();
    expect(filtersActive(NO_FILTERS)).toBe(false);
  });
  it('a filter alone searches with an empty query (type, size, date, hidden)', () => {
    expect(searchInput('', 'library', {...NO_FILTERS, categories: ['image', 'video'], size: 'large', modified: 'week', hidden: true}, now))
      .toEqual({query: '', path: 'library', limit: 200, categories: ['image', 'video'], minSize: 100 * 1024 * 1024, modifiedAfter: now - 7 * 86_400_000, showHidden: true});
  });
  it('«Папки» alone is kind=dir; 1–100 МБ sets both ends', () => {
    expect(searchInput('отчёт', 'workspaces', {...NO_FILTERS, categories: ['folder'], size: 'medium'}, now)).toEqual({query: 'отчёт', path: 'workspaces', limit: 200, kind: 'dir', minSize: 1024 * 1024, maxSize: 100 * 1024 * 1024});
  });
  it('content search wants 2–200 characters on one line', () => {
    expect(contentQueryOk('a')).toBe(false);
    expect(contentQueryOk('ab')).toBe(true);
    expect(contentQueryOk('a\nb')).toBe(false);
    expect(contentQueryOk('x'.repeat(201))).toBe(false);
  });
  it('the categories are the server\'s (minus «other»)', () => {
    expect(CATEGORIES.map(item => item.id)).toEqual(['folder', 'image', 'video', 'audio', 'pdf', 'document', 'spreadsheet', 'presentation', 'archive', 'code', 'text']);
  });
});

describe('conflicts, storage, kinds, zip', () => {
  it('says what a move/copy with skips did', () => {
    expect(conflictDone('move', 3, 3)).toBe('Перемещено');
    expect(conflictDone('copy', 3, 1)).toBe('Скопировано: 1 из 3, остальное пропущено');
    expect(conflictDone('copy', 2, 0)).toBe('Ничего не изменилось — всё пропущено');
  });
  it('storage line and percent', () => {
    const usage = {total: 400 * 1024 ** 3, free: 120 * 1024 ** 3, used: 280 * 1024 ** 3, roots: []};
    expect(usageLine(usage)).toBe('Свободно 120 ГБ из 400 ГБ');
    expect(usagePercent(usage)).toBe(70);
    expect(usageLine(null)).toBe('');
    expect(bigSize(1536)).toBe('1,5 КБ');
  });
  it('text files open in the editor up to 4 МБ; PDFs in the viewer', () => {
    expect(isTextFile(file('config.json'))).toBe(true);
    expect(isTextFile(file('Dockerfile'))).toBe(true);
    expect(isTextFile(file('notes.txt', {size: 5 * 1024 * 1024}))).toBe(false);
    expect(isTextFile(file('photo.jpg', {mime: 'image/jpeg'}))).toBe(false);
    expect(isPdf(file('Договор.PDF'))).toBe(true);
  });
  it('folders and selections go out as one zip named after what is in it', () => {
    expect(zipName([file('Фото', {kind: 'dir'})])).toBe('Фото.zip');
    expect(zipName([file('отчёт.pdf')])).toBe('отчёт.zip');
    expect(zipName([file('a'), file('b')])).toBe('Архив.zip');
    expect(needsZip([file('a'), file('B', {kind: 'dir'})])).toBe(true);
    expect(needsZip([file('a')])).toBe(false);
  });
});

describe('plain-text editor line endings', () => {
  it('a CRLF file is edited with \\n and saved back as CRLF', () => {
    const shown = editorText('a\r\nb\r\nc');
    expect(shown).toEqual({text: 'a\nb\nc', eol: '\r\n'});
    expect(fileText(shown.text + '\nd', shown.eol)).toBe('a\r\nb\r\nc\r\nd');
  });
  it('an LF file stays LF', () => {
    const shown = editorText('a\nb\n');
    expect(shown.eol).toBe('\n');
    expect(fileText(shown.text, shown.eol)).toBe('a\nb\n');
  });
  it('editing stops at 1 MiB', () => expect(EDIT_LIMIT).toBe(1024 * 1024));
});

describe('beta.38 repairs', () => {
  it('recursive rights give files the folder mode without «запуск»', () => {
    expect(filesModeOf(0o755)).toBe(0o644);
    expect(filesModeOf(0o750)).toBe(0o640);
    expect(filesModeOf(0o700)).toBe(0o600);
  });
  it('text decoded with U+FFFD (not UTF-8) is flagged so the editor stays read-only', () => {
    expect(lossyText('Привет')).toBe(false);
    expect(lossyText('\uFFFD\uFFFD\uFFFD')).toBe(true);
  });
  it('folder upload toast: plural forms, the real cut reason, skipped names', () => {
    const base = {name: 'Фото', emptyDirs: [], truncated: false};
    expect(folderUploadText({...base, items: [1]})).toBe('Загружается папка «Фото»: 1 файл');
    expect(folderUploadText({...base, items: [1, 2, 3]})).toBe('Загружается папка «Фото»: 3 файла');
    expect(folderUploadText({...base, items: new Array(25).fill(0)})).toBe('Загружается папка «Фото»: 25 файлов');
    expect(folderUploadText({...base, items: [1], truncated: true, truncatedBy: 'depth'})).toMatch(/глубже 32 уровней/);
    expect(folderUploadText({...base, items: [1], truncated: true, truncatedBy: 'limit'})).toMatch(/только первые 5000 файлов/);
    expect(folderUploadText({...base, items: [1], truncated: true})).toMatch(/первые 5000/);
    expect(folderUploadText({...base, items: [1, 2], skipped: ['Фото/Backups', 'Фото/data'], skippedCount: 2}, 1))
      .toBe('Загружается папка «Фото»: 2 файла. Пропущено — сервер не принимает такие имена: «Backups», «data». Не созданы пустые папки: 1');
    expect(folderUploadText({...base, items: []})).toBe('Папка «Фото» создана');
  });
});
