import {composeDoc, continueList, fromBlocks, groupNotes, previewText, rowDate, splitDoc, toBlocks, toMs, toggleBold, toggleLine, type NoteSummary} from '../model';

const now = new Date(2026, 9, 25, 15, 0).getTime();
const at = (days: number, hour = 10) => {const date = new Date(now); date.setDate(date.getDate() - days); date.setHours(hour, 5, 0, 0); return date.getTime();};
const note = (id: string, ms: number, extra: Partial<NoteSummary> = {}): NoteSummary => ({id, title: id, folderId: null, spaceId: 's', revision: 1, updatedAt: new Date(ms).toISOString(), ...extra});

describe('spaces model', () => {
  it('reads seconds, milliseconds and ISO timestamps', () => {
    expect(toMs(1791822162)).toBe(1791822162000);
    expect(toMs(1791822162000)).toBe(1791822162000);
    expect(toMs('2026-10-25T10:00:00.000Z')).toBe(Date.parse('2026-10-25T10:00:00.000Z'));
    expect(toMs(null)).toBeNull();
  });

  it('groups pinned first, then by day ranges and months', () => {
    const groups = groupNotes([note('old', at(80)), note('today', at(0)), note('pin', at(40), {isPinned: 1}), note('y', at(1)), note('w', at(4)), note('m', at(12)), note('prev', new Date(2025, 2, 3).getTime())], now);
    expect(groups.map(group => [group.title, group.notes.map(item => item.id)])).toEqual([
      ['Закреплённые', ['pin']], ['Сегодня', ['today']], ['Вчера', ['y']], ['Последние 7 дней', ['w']], ['Последние 30 дней', ['m']], ['Август', ['old']], ['Март 2025', ['prev']],
    ]);
  });

  it('formats row dates like Notes', () => {
    expect(rowDate(at(0, 9), now)).toBe('9:05');
    expect(rowDate(at(1), now)).toBe('Вчера');
    expect(rowDate(new Date(2026, 9, 21, 12).getTime(), now)).toBe('среда');
    expect(rowDate(new Date(2026, 9, 2).getTime(), now)).toBe('2 окт.');
    expect(rowDate(new Date(2025, 0, 2).getTime(), now)).toBe('2 янв. 2025');
  });

  it('previews text without markdown marks and without the repeated title', () => {
    expect(previewText('Покупки\n- [ ] **молоко**\n- хлеб ![фото](gora-asset://abc)', 'Покупки')).toBe('молоко хлеб');
    expect(previewText('## План\n[ссылка](https://x.y) дальше', 'Другое')).toBe('План ссылка дальше');
    expect(previewText('', 'x')).toBe('');
  });

  it('round-trips title and markdown through the editor document', () => {
    for (const [title, body] of [['Заметка', 'текст\n\n- [ ] пункт'], ['Только заголовок', ''], ['', 'без заголовка'], ['Пробел в конце ', '\nтекст']]) {
      const doc = composeDoc(title, body);
      const line = doc.split('\n')[0];
      expect(splitDoc(doc, {line, title})).toEqual({title, body});
    }
    expect(splitDoc('# Новый заголовок\nтело')).toEqual({title: 'Новый заголовок', body: 'тело'});
  });

  it('keeps inline images as blocks and serialises them back byte for byte', () => {
    const docs = ['T\nтекст\n![фото](gora-asset://a1)\nдальше', 'T\n![a](gora-asset://a)\n![b](gora-asset://b)', 'T\n![a](gora-asset://a)\n\n![b](gora-asset://b)\n', '![x](gora-asset://x)\nтело'];
    for (const doc of docs) expect(fromBlocks(toBlocks(doc))).toBe(doc);
    const blocks = toBlocks('T\n![a](gora-asset://a)');
    expect(blocks.map(block => block.kind)).toEqual(['text', 'image', 'text']);
    expect(blocks[0]).toEqual({kind: 'text', text: 'T'});
    expect(toBlocks('![x](gora-asset://x)\nтело')[0]).toEqual({kind: 'text', text: '![x](gora-asset://x)\nтело'});
  });

  it('toggles heading, list and checklist marks on the selected lines', () => {
    expect(toggleLine('a\nb', {start: 2, end: 2}, 'heading')).toEqual({text: 'a\n## b', selection: {start: 5, end: 5}});
    expect(toggleLine('a\n## b', {start: 5, end: 5}, 'heading').text).toBe('a\nb');
    expect(toggleLine('x\ny', {start: 0, end: 3}, 'list').text).toBe('- x\n- y');
    expect(toggleLine('- x', {start: 3, end: 3}, 'list').text).toBe('x');
    expect(toggleLine('x', {start: 0, end: 0}, 'check').text).toBe('- [ ] x');
    expect(toggleLine('- [ ] x', {start: 7, end: 7}, 'check').text).toBe('- [x] x');
    expect(toggleLine('- [x] x', {start: 7, end: 7}, 'check').text).toBe('- [ ] x');
    expect(toggleLine('- x', {start: 3, end: 3}, 'check').text).toBe('- [ ] x');
  });

  it('wraps and unwraps bold', () => {
    expect(toggleBold('a word b', {start: 2, end: 6})).toEqual({text: 'a **word** b', selection: {start: 4, end: 8}});
    expect(toggleBold('a **word** b', {start: 4, end: 8})).toEqual({text: 'a word b', selection: {start: 2, end: 6}});
    expect(toggleBold('ab', {start: 1, end: 1})).toEqual({text: 'a****b', selection: {start: 3, end: 3}});
  });

  it('continues and ends lists on Enter', () => {
    expect(continueList('- [x] молоко', '- [x] молоко\n')).toEqual({text: '- [x] молоко\n- [ ] ', selection: {start: 19, end: 19}});
    expect(continueList('1. раз', '1. раз\n')?.text).toBe('1. раз\n2. ');
    expect(continueList('- a\n- ', '- a\n- \n')).toEqual({text: '- a\n', selection: {start: 4, end: 4}});
    expect(continueList('просто', 'просто\n')).toBeNull();
    expect(continueList('- a', '- ab')).toBeNull();
  });
});
