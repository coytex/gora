import {finishedJobIds, finishedKeys, hiddenJobs, jobFolder, stripOf, transferRows} from '../transfers-logic';
import {isZip} from '../logic';

const up = (id: string, state: string, extra: Record<string, unknown> = {}) => ({id, name: `${id}.jpg`, dir: 'library', size: 100, sent: 0, state, ...extra});
const NOW = 1_800_000_000_000;

describe('D22 strip', () => {
  it('says «Загрузка 2 файла · 63 %» while something goes', () => {
    expect(stripOf([up('a', 'uploading', {sent: 50}), up('b', 'queued', {sent: 76})])).toEqual({text: 'Загрузка 2 файла · 63 %', retry: false});
    expect(stripOf([up('a', 'uploading', {sent: 10})])?.text).toBe('Загрузка 1 файл · 10 %');
  });
  it('says «Не загружено: 1» with a retry while something failed, and shows jobs of the server', () => {
    expect(stripOf([up('a', 'failed')])).toEqual({text: 'Не загружено: 1', retry: true});
    expect(stripOf([], [{id: 'j', kind: 'compress', state: 'running'}])?.text).toBe('Сжимаем…');
    expect(stripOf([], [{id: 'j', kind: 'extract', state: 'running'}])?.text).toBe('Распаковываем…');
  });
  it('keeps «Загружено» for an hour after the last one finished and shows nothing otherwise', () => {
    expect(stripOf([{...up('a', 'done'), finishedAt: NOW - 600_000}], [], NOW)?.text).toBe('Загружено: 1');
    expect(stripOf([{...up('a', 'done'), finishedAt: NOW - 4_000_000}], [], NOW)).toBeNull();
    expect(stripOf([up('a', 'done')], [], NOW)).toBeNull();
    expect(stripOf([], [])).toBeNull();
  });
});

describe('D27 rows', () => {
  it('names the status in words and gives one word of action', () => {
    const rows = transferRows([up('a', 'uploading', {sent: 63}), up('b', 'failed', {error: 'NO_SPACE'}), up('c', 'done'), up('d', 'queued')]);
    expect(rows.map(row => [row.status, row.action])).toEqual([['Загрузка 63 %', 'cancel'], ['Ошибка: нет места', 'retry'], ['Готово', null], ['Ожидает сети', 'cancel']]);
    expect(rows[0].progress).toBe(63);
    expect(finishedKeys(rows)).toEqual(['c']);
  });
  it('groups a folder upload into one row and lists the jobs of the server (title, percent of bytes) with their cancel', () => {
    const rows = transferRows([up('a', 'uploading', {relativeDir: 'Фото/2026'}), up('b', 'done', {relativeDir: 'Фото/2026'})], [{id: 'j1', kind: 'compress', title: 'Отчёты.zip', state: 'running', done: 40, total: 100}, {id: 'j2', kind: 'extract', title: 'Фото.zip', state: 'failed', error: 'нет места на диске', sources: ['library/Фото.zip'], target: 'library'}]);
    expect(rows[0].name).toBe('Папка Фото');
    expect(rows[0].status).toBe('Загрузка 1 из 2 · 50 %');
    expect(rows[1]).toMatchObject({name: 'Отчёты.zip', status: 'Сжимаем · 40 %', action: 'cancel', progress: 40});
    expect(rows[2]).toMatchObject({name: 'Фото.zip', status: 'Ошибка: нет места на диске', action: 'retry', finished: true});
  });
  it('a failed job can be retried and hidden; a finished upload opens its folder', () => {
    hiddenJobs.clear();
    const failed = {id: 'j2', kind: 'compress', title: 'Архив.zip', state: 'failed', error: null, sources: ['library/a'], target: 'library'};
    const rows = transferRows([up('c', 'done')], [failed]);
    expect(rows[0].target).toBe('library');
    expect(finishedJobIds(rows)).toEqual(['j2']);
    hiddenJobs.add('j2');
    expect(transferRows([], [failed])).toEqual([]);
    hiddenJobs.clear();
  });
  it('«Открыть» leads to the folder of the made archive, or into the unpacked folder', () => {
    expect(jobFolder({id: 'a', kind: 'compress', state: 'done', result: {name: 'a.zip', path: 'library/x/a.zip', kind: 'file', size: 1, mtimeMs: 1, mime: null}, target: 'library/x'})).toBe('library/x');
    expect(jobFolder({id: 'a', kind: 'extract', state: 'done', result: {name: 'a', path: 'library/a', kind: 'dir', size: 0, mtimeMs: 1, mime: null}})).toBe('library/a');
    expect(jobFolder({id: 'a', kind: 'extract', state: 'running', target: 'library'})).toBe('library');
  });
  it('knows a zip by name or type', () => {
    expect(isZip({kind: 'file', name: 'a.ZIP', mime: null})).toBe(true);
    expect(isZip({kind: 'file', name: 'a', mime: 'application/zip'})).toBe(true);
    expect(isZip({kind: 'dir', name: 'a.zip', mime: null})).toBe(false);
    expect(isZip({kind: 'file', name: 'a.txt', mime: 'text/plain'})).toBe(false);
  });
});
