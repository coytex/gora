import {NO_SHARE, OFFLINE_SHARE, glyphOf, isOfflineFailure, noteTitleOf, previewOf, shareActions, shareSubtitle, textGist} from '../share-logic';

const item = (n: number, size = 1_048_576) => ({id: `i${n}`, name: `IMG_${n}.jpg`, size, mime: 'image/jpeg'});
const all = {chats: true, projects: true, files: true, hub: true};

describe('D46 share sheet logic', () => {
  it('the subtitle is a number and a size, a single name, or the first words of a text', () => {
    expect(shareSubtitle(null, null)).toBe('Читаем…');
    expect(shareSubtitle([], null)).toBe('Нечего отправлять');
    expect(shareSubtitle([item(1, 4_404_019)], null)).toBe('IMG_1.jpg · 4,2 МБ');
    expect(shareSubtitle([item(1), item(2), item(3)], null)).toBe('3 файла · 3,0 МБ');
    expect(shareSubtitle([item(1), item(2)], null)).toBe('2 файла · 2,0 МБ');
    expect(shareSubtitle(Array.from({length: 120}, (_, i) => item(i)), null)).toBe('120 файлов · 120 МБ');
    expect(shareSubtitle([], 'Купить хлеб, молоко и сыр на выходные и ещё много всего')).toMatch(/^Текст · Купить хлеб, молоко и сыр/);
  });
  it('shows up to four previews and says how many more', () => {
    expect(previewOf(Array.from({length: 120}, (_, i) => item(i)))).toMatchObject({rest: 116});
    expect(previewOf([item(1), item(2)]).shown).toHaveLength(2);
  });
  it('files: Спросить Gora, В проект…, В файлы; text: Спросить Gora, В проект…, В заметку', () => {
    expect(shareActions(false, all).map(action => action.title)).toEqual(['Спросить Gora', 'В проект…', 'В файлы']);
    expect(shareActions(true, all).map(action => action.title)).toEqual(['Спросить Gora', 'В проект…', 'В заметку']);
  });
  it('a role hides what it may not do; with nothing left the sheet says it cannot send', () => {
    expect(shareActions(false, {...all, files: false}).map(action => action.id)).toEqual(['ask', 'project']);
    expect(shareActions(false, {chats: false, projects: false, files: true, hub: false}).map(action => action.id)).toEqual(['files']);
    expect(shareActions(true, {chats: true, projects: false, files: false, hub: false}).map(action => action.id)).toEqual(['ask']);
    expect(shareActions(false, {chats: false, projects: false, files: false, hub: true})).toEqual([]);
    expect(NO_SHARE).toBe('Этот телефон не может отправлять в Gora');
  });
  it('no link means «Нет связи. Не отправлено. Откройте Gora и повторите.», nothing is queued', () => {
    expect(isOfflineFailure('NETWORK_UNCERTAIN')).toBe(true);
    expect(isOfflineFailure('TUNNEL_CLOSED')).toBe(true);
    expect(isOfflineFailure('CONFLICT')).toBe(false);
    expect(OFFLINE_SHARE).toBe('Нет связи. Не отправлено. Откройте Gora и повторите.');
  });
  it('glyph by type, a gist and a note title', () => {
    expect(glyphOf({name: 'a.png', mime: 'image/png'})).toBe('image');
    expect(glyphOf({name: 'a.m4a', mime: 'audio/mp4'})).toBe('volume');
    expect(glyphOf({name: 'Отчёт.pdf', mime: 'application/pdf'})).toBe('file-text');
    expect(glyphOf({name: 'app.apk', mime: 'application/vnd.android.package-archive'})).toBe('file');
    expect(textGist('  много   пробелов  ')).toBe('много пробелов');
    expect(noteTitleOf('\n\nПервая строка заметки\nвторая')).toBe('Первая строка заметки');
    expect(noteTitleOf('   ')).toBe('Без названия');
  });
});

import {CODE_SYMBOLS, insertAt, isCodeFile, symbolLabel} from '../logic';
describe('D26 symbol row', () => {
  it('has the symbols a phone keyboard hides, Tab last', () => {
    expect(CODE_SYMBOLS.slice(0, 8)).toEqual(['{', '}', '(', ')', '[', ']', '<', '>']);
    expect(CODE_SYMBOLS[CODE_SYMBOLS.length - 1]).toBe('\t');
    expect(symbolLabel('\t')).toBe('Tab');
    expect(CODE_SYMBOLS).toContain('\\');
  });
  it('types a symbol at the cursor or over a selection', () => {
    expect(insertAt('ab', {start: 1, end: 1}, '{')).toEqual({text: 'a{b', cursor: 2});
    expect(insertAt('abcd', {start: 3, end: 1}, '(')).toEqual({text: 'a(d', cursor: 2});
    expect(insertAt('x', {start: 9, end: 9}, ';')).toEqual({text: 'x;', cursor: 2});
  });
  it('plain notes and logs get no row, code does', () => {
    expect(isCodeFile('notes.txt')).toBe(false);
    expect(isCodeFile('README.md')).toBe(false);
    expect(isCodeFile('app.config.json')).toBe(true);
    expect(isCodeFile('deploy.sh')).toBe(true);
  });
});
