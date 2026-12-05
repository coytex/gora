import {allNotesView, askRow, deleteTargets, exportText, noteWhere, onThisDayLine, pinnedNotes, recentNotes, spaceMeta, trashEmpty, trashLine, trashRows} from '../spaces-logic';
import {moveTree} from '../MoveSheet';
import {conversationLine, conversationTitle, historyEntries, sourcesLine, splitComments, versionSize} from '../note-sheets-logic';
import {NOTE_TEMPLATES, showTemplates, templateDoc} from '../../../gora/templates';
import type {NoteSummary} from '../model';

const note = (id: string, at: number, extra: Partial<NoteSummary> = {}): NoteSummary => ({id, title: id, folderId: null, spaceId: 's1', revision: 1, updatedAt: at, ...extra});
const NOW = Date.UTC(2026, 10, 20, 12);
const SEC = (ms: number) => Math.floor(ms / 1000);

describe('D33 sections', () => {
  const list = [note('old', SEC(NOW - 9e8)), note('pin', SEC(NOW - 8e8), {isPinned: 1}), note('n1', SEC(NOW - 1e6)), note('n2', SEC(NOW - 2e6)), note('n3', SEC(NOW - 3e6)), note('n4', SEC(NOW - 4e6)), note('n5', SEC(NOW - 5e6)), note('pin2', SEC(NOW - 1e5), {isPinned: true})];
  it('«Закреплённые» are the pinned ones, newest first; «Недавние» are the four latest that are not pinned', () => {
    expect(pinnedNotes(list).map(item => item.id)).toEqual(['pin2', 'pin']);
    expect(recentNotes(list).map(item => item.id)).toEqual(['n1', 'n2', 'n3', 'n4']);
  });
  it('«Все заметки» filters by space and sorts new or old first', () => {
    const mixed = [note('a', 10, {spaceId: 's1'}), note('b', 30, {spaceId: 's2'}), note('c', 20, {spaceId: 's1'})];
    expect(allNotesView(mixed, 'all', 'new').map(item => item.id)).toEqual(['b', 'c', 'a']);
    expect(allNotesView(mixed, 's1', 'old').map(item => item.id)).toEqual(['a', 'c']);
  });
  it('writes «В этот день» as «3 года назад · Поездка в Сочи» and skips this year', () => {
    const now = new Date(2026, 10, 20);
    expect(onThisDayLine({title: 'Поездка в Сочи', yearsAgo: 3})).toBe('3 года назад · Поездка в Сочи');
    expect(onThisDayLine({title: 'Х', yearsAgo: 1})).toBe('1 год назад · Х');
    expect(onThisDayLine({title: 'Х', yearsAgo: 5})).toBe('5 лет назад · Х');
    expect(onThisDayLine({title: '', createdAt: new Date(2023, 10, 20).toISOString()}, now)).toBe('3 года назад · Без названия');
    expect(onThisDayLine({title: 'Х', createdAt: new Date(2026, 1, 1).toISOString()}, now)).toBeNull();
    expect(onThisDayLine({title: 'Х'})).toBeNull();
  });
  it('words of a row: space meta, «пространство · вчера», the ask row', () => {
    expect(spaceMeta({description: ' Песни '}, 3)).toBe('Песни');
    expect(spaceMeta({description: ''}, 3)).toBe('3 папки');
    expect(spaceMeta({description: ''}, 0)).toBe('Заметки');
    expect(noteWhere('Работа', 'вчера')).toBe('Работа · вчера');
    expect(noteWhere(undefined, 'вчера')).toBe('вчера');
    expect(askRow('что я решил про релиз')).toBe('Спросить Gora: «что я решил про релиз»');
    expect(askRow('а'.repeat(60))).toBe(`Спросить Gora: «${'а'.repeat(40)}…»`);
  });
  it('offers every other space for a deletion, the default one first, and none when it is the only one', () => {
    const spaces = [{id: 'x', name: 'X'}, {id: 'diary-default', name: 'Дневник'}, {id: 'y', name: 'Y'}];
    expect(deleteTargets(spaces, 'y').map(space => space.id)).toEqual(['diary-default', 'x']);
    expect(deleteTargets([{id: 'y', name: 'Y'}], 'y')).toEqual([]);
  });
});

describe('D40 trash', () => {
  it('says how long ago and, for a folder, from which space', () => {
    expect(trashLine({deletedAt: NOW - 3 * 86_400_000}, false, NOW)).toBe('удалена 3 дня назад');
    expect(trashLine({deletedAt: NOW - 3600_000}, false, NOW)).toBe('удалена сегодня');
    expect(trashLine({deletedAt: NOW - 86_400_000 * 1.2}, true, NOW)).toBe('удалена вчера');
    expect(trashLine({deletedAt: NOW - 3 * 86_400_000, spaceName: 'Работа'}, true, NOW)).toBe('удалена 3 дня назад · из «Работа»');
    expect(trashLine({}, true)).toBe('');
  });
  it('takes the trash from the server newest first and names the space of a folder', () => {
    const rows = trashRows({spaces: [{id: 's1', name: 'Старое', deletedAt: 10}, {id: 's2', name: 'Новое', deletedAt: 20}], folders: [{id: 'f1', name: 'Папка', spaceId: 'sp', deletedAt: 5}]}, [{id: 'sp', name: 'Работа'}]);
    expect(rows.spaces.map(item => item.id)).toEqual(['s2', 's1']);
    expect(rows.folders[0].spaceName).toBe('Работа');
    expect(trashEmpty(rows)).toBe(false);
    expect(trashEmpty(trashRows(null, []))).toBe(true);
  });
});

describe('D39 sheets, D38 lines, templates', () => {
  it('lists versions newest first with «вы» or «Gora» and a size', () => {
    const rows = historyEntries([{id: 'h1', entryId: 'e', revision: 1, snapshot: JSON.stringify({title: 'a', contentMarkdown: 'ab'}), actor: 'user', createdAt: 1000}, {id: 'h2', entryId: 'e', revision: 2, snapshot: JSON.stringify({title: 'a', contentMarkdown: 'abc'}), actor: 'agent', createdAt: 5000}, {id: 'h3', entryId: 'e', revision: 3, snapshot: '{broken', createdAt: null}]);
    expect(rows.map(row => row.id)).toEqual(['h2', 'h1', 'h3']);
    expect(rows.map(row => row.author)).toEqual(['Gora', 'вы', 'вы']);
    expect(rows.map(row => row.text)).toEqual(['abc', 'ab', '']);
    expect(rows[2].dateText).toBe('Версия 3');
    expect(versionSize('abc')).toMatch(/3/);
  });
  it('folds the resolved comments apart', () => {
    const {open, resolved} = splitComments([{id: 'a', entryId: 'e', body: '1', createdAt: 3}, {id: 'b', entryId: 'e', body: '2', createdAt: 1, resolved: 1}, {id: 'c', entryId: 'e', body: '3', createdAt: 2}]);
    expect(open.map(item => item.id)).toEqual(['c', 'a']);
    expect(resolved.map(item => item.id)).toEqual(['b']);
  });
  it('writes the context line of a conversation and the list line', () => {
    expect(sourcesLine(7, 2)).toBe('Источники: 7 заметок и 2 файла');
    expect(sourcesLine(1, 0)).toBe('Источники: 1 заметка');
    expect(sourcesLine(0, 5)).toBe('Источники: 5 файлов');
    expect(sourcesLine(0, 0)).toBeNull();
    expect(conversationLine(1, 4, () => 'вчера')).toBe('вчера · 4 сообщения');
    expect(conversationLine(1, undefined, () => 'вчера')).toBe('вчера');
    expect(conversationLine(null, 1, () => 'x')).toBe('1 сообщение');
    expect(conversationTitle('  ')).toBe('Новая беседа');
  });
  it('has six plain templates, offered only to a new empty note', () => {
    expect(NOTE_TEMPLATES).toHaveLength(6);
    expect(templateDoc(NOTE_TEMPLATES[0]).split('\n')[0]).toBe('Встреча');
    expect(NOTE_TEMPLATES.every(template => template.label && template.body)).toBe(true);
    expect(showTemplates('', false)).toBe(true);
    expect(showTemplates(' \n', false)).toBe(true);
    expect(showTemplates('a', false)).toBe(false);
    expect(showTemplates('', true)).toBe(false);
  });
});

describe('D34 export text and D37 move tree', () => {
  it('puts the notes of an export into one text, says when there is nothing or too much, and notes pictures', () => {
    expect(exportText([])).toEqual({kind: 'empty'});
    const out = exportText([{path: 'a.md', content: 'Раз'}, {path: 'b.md', content: 'Два', assets: [{}]}]);
    expect(out).toMatchObject({kind: 'ok', pictures: true});
    expect(out.kind === 'ok' && out.text).toBe('<!-- a.md -->\nРаз\n\n---\n\n<!-- b.md -->\nДва');
    expect(exportText([{path: 'x.md', content: 'я'.repeat(500_000)}])).toEqual({kind: 'big'});
  });
  it('keeps every folder choosable: the indent stops at three levels and deeper ones read «… ›»', () => {
    const f = (id: string, parentId: string | null) => ({id, name: id, parentId});
    const rows = moveTree([f('a', null), f('b', 'a'), f('c', 'b'), f('d', 'c'), f('e', 'd')]);
    expect(rows.map(row => row.folder.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(rows.map(row => row.depth)).toEqual([0, 1, 2, 3, 3]);
    expect(rows[4].label.startsWith('… ›')).toBe(true);
    expect(rows[3].label.startsWith('… ›')).toBe(false);
  });
});
