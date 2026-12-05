import {corrections, vocabularyUnavailable} from '../vocabulary';

describe('corrections (Исправить)', () => {
  it('finds one replaced word with what was heard', () => {
    expect(corrections('Позвони Артёму завтра', 'Позвони Артуру завтра')).toEqual([{term: 'Артуру', heard: 'Артёму'}]);
  });
  it('groups a changed phrase into one chip', () => {
    expect(corrections('встреча с иван петровым в три', 'встреча с Иваном Петровичем в три')).toEqual([{term: 'Иваном Петровичем', heard: 'иван петровым'}]);
  });
  it('ignores case, ё/е and punctuation-only edits', () => {
    expect(corrections('привет гора, как дела', 'Привет, Гора! Как дела?')).toEqual([]);
    expect(corrections('Артем', 'Артём')).toEqual([]);
  });
  it('reports an insertion with nothing heard', () => {
    expect(corrections('напомни купить молоко', 'напомни купить Danone молоко')).toEqual([{term: 'Danone', heard: ''}]);
  });
  it('returns nothing for empty input and caps the count', () => {
    expect(corrections('', 'текст')).toEqual([]);
    expect(corrections('а б в г д е ж', 'один два три четыре пять шесть семь')).toHaveLength(1);
    expect(corrections('а x б x в x г x д x е x ж', 'один x два x три x четыре x пять x шесть x семь', 3)).toHaveLength(3);
  });
});

describe('vocabularyUnavailable', () => {
  it('treats unknown routes and lost connections as «not yet»', () => {
    expect(vocabularyUnavailable({code: 'PROCEDURE_NOT_FOUND'})).toBe(true);
    expect(vocabularyUnavailable({code: 'TUNNEL_CLOSED'})).toBe(true);
    expect(vocabularyUnavailable(new Error('boom'))).toBe(true);
    expect(vocabularyUnavailable({code: 'FORBIDDEN'})).toBe(false);
  });
});
