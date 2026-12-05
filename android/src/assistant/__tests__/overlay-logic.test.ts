import {QUICK, saveLine} from '../overlay-logic';

describe('D45 assistant sheet', () => {
  it('quick starts: the conversation mode first, then tasks, calendar and a reminder; nothing subject-specific', () => {
    expect(QUICK.map(item => item.label)).toEqual(['Режим разговора', 'Задачи на сегодня', 'Что в календаре?', 'Напомни…']);
    expect(QUICK.filter(item => item.label.includes('Позвонить') || item.label.includes('Досье'))).toEqual([]);
    expect(QUICK.find(item => item.label === 'Напомни…')?.prefill).toBe('Напомни мне ');
    expect(QUICK.find(item => item.label === 'Режим разговора')?.talk).toBe(true);
    expect(QUICK.filter(item => item.send).every(item => /\?$/.test(item.send!))).toBe(true);
  });
  it('the saved line names the space the owner used, never a fixed one', () => {
    expect(saveLine({space: 'Работа'})).toBe('Сохранено в «Работа»');
    expect(saveLine({space: 'Дневник'})).toBe('Сохранено в «Дневник»');
  });
});
