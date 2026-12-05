import {categorySuggestions, countsMeta, deadlineLabel, eventLabel, goalColor, inScope, parseNumber, progressCaption} from '../goals';

describe('goals v2 helpers (2.0.0-beta.15)', () => {
  it('captions progress per mode', () => {
    expect(progressCaption({progressMode: 'value', currentValue: 12, targetValue: 24, unit: 'книги', manualProgress: null, steps: {done: 0, total: 0}})).toBe('12 / 24 книги');
    expect(progressCaption({progressMode: 'value', currentValue: 1500.5, targetValue: null, unit: null, manualProgress: null, steps: {done: 0, total: 0}})).toBe('1 500,5'.replace(' ', ' '));
    expect(progressCaption({progressMode: 'manual', currentValue: 0, targetValue: null, unit: null, manualProgress: 45, steps: {done: 0, total: 0}})).toBe('45%');
    expect(progressCaption({progressMode: 'manual', currentValue: 0, targetValue: null, unit: null, manualProgress: null, steps: {done: 0, total: 0}})).toBe('прогресс не задан');
    expect(progressCaption({progressMode: 'steps', currentValue: 0, targetValue: null, unit: null, manualProgress: null, steps: {done: 3, total: 5}})).toBe('3 из 5 шагов');
    expect(progressCaption({progressMode: 'steps', currentValue: 0, targetValue: null, unit: null, manualProgress: null, steps: {done: 0, total: 0}})).toBe('шагов пока нет');
    expect(progressCaption({progressMode: 'steps', currentValue: 0, targetValue: null, unit: null, manualProgress: null, steps: {done: 0, total: 3}})).toBe('3 шага впереди');
    expect(progressCaption({progressMode: 'value', currentValue: 0, targetValue: 1, unit: null, manualProgress: null, steps: {done: 0, total: 0}})).toBe('цель — 1');
    expect(progressCaption({progressMode: 'manual', currentValue: 0, targetValue: null, unit: null, manualProgress: 0, steps: {done: 0, total: 0}})).toBe('ещё не начата');
  });
  it('labels deadlines and history', () => {
    expect(deadlineLabel(null)).toBeNull();
    expect(deadlineLabel(5, 'done')).toEqual({text: 'достигнута', tone: 'normal'});
    expect(deadlineLabel(-3)).toEqual({text: 'срок прошёл · обновить срок?', tone: 'overdue'});
    expect(deadlineLabel(0)).toEqual({text: 'дедлайн сегодня', tone: 'urgent'});
    expect(deadlineLabel(6)).toEqual({text: 'осталось 6 дней', tone: 'soon'});
    expect(deadlineLabel(90)).toEqual({text: 'осталось ≈ 3 месяца', tone: 'normal'});
    expect(eventLabel({kind: 'created', body: null, value: null})).toBe('Цель создана');
    expect(eventLabel({kind: 'status', body: 'paused', value: null})).toBe('Статус: на паузе');
    expect(eventLabel({kind: 'progress', body: 'manual', value: 40})).toBe('Прогресс: 40%');
    expect(eventLabel({kind: 'progress', body: null, value: 12}, 'км')).toBe('Прогресс: 12 км');
    expect(eventLabel({kind: 'milestone', body: '✓ Глава 1', value: null})).toBe('Шаг выполнен: Глава 1');
    expect(eventLabel({kind: 'note', body: 'Заметка', value: null})).toBe('Заметка');
  });
  it('scopes, categories, counts, numbers, colours', () => {
    expect(inScope('cancelled', 'done')).toBe(true); expect(inScope('paused', 'active')).toBe(false);
    expect(categorySuggestions([{category: ' здоровье '}, {category: null}], ['Здоровье', 'Дом'])).toEqual(['здоровье', 'Дом']);
    expect(countsMeta([])).toBeNull();
    expect(countsMeta([{status: 'active'}, {status: 'active'}, {status: 'paused'}, {status: 'done'}])).toBe('2 в работе · 1 на паузе · 1 завершена');
    expect(parseNumber(' 1 500,5 ')).toBe(1500.5); expect(parseNumber('')).toBeNull(); expect(Number.isNaN(parseNumber('abc'))).toBe(true);
    expect(goalColor('#10B981')).toBe('#10B981'); expect(goalColor('violet')).toBe('#8B5CF6'); expect(goalColor(null)).toBe('#8B5CF6');
  });
});
