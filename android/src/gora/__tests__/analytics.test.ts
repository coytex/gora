import {countsLine, dayTitle, generateAndWait, indexText, indexValue, normalizeResult, twoWeeks, type DayResult} from '../analytics';

const ready = (generatedAt: number): DayResult => ({date: '2026-10-24', status: 'ready', analytics: {date: '2026-10-24', generatedAt, indices: {mood: 7, energy: 6.5, stress: 3, focus: null}, discipline: 80, summary: 'Текст', recommendations: ['Сон'], counts: {diary: 3, habitsDone: 4, habitsScheduled: 5, tasks: 2, agents: 0, people: 1}}});

describe('day analytics', () => {
  it('normalises server answers and never invents a ready day', () => {
    expect(normalizeResult(null, 'd')).toEqual({date: 'd', status: 'error', error: 'Сервер вернул непонятный ответ'});
    expect(normalizeResult({status: 'missing'}, 'd')).toEqual({date: 'd', status: 'missing'});
    expect(normalizeResult({status: 'error', error: 'Аналитика недоступна: timeout'}, 'd')).toMatchObject({status: 'error', error: 'Аналитика недоступна: timeout'});
    expect(normalizeResult({status: 'ready', analytics: {}}, 'd').status).toBe('error');
    const value = normalizeResult({status: 'ready', analytics: {summary: 's', indices: {mood: 12, energy: 'x', stress: 2.25}, discipline: 104, recommendations: ['a', '', 3]}}, 'd');
    expect(value).toMatchObject({status: 'ready', analytics: {indices: {mood: 10, energy: null, stress: 2.3, focus: null}, discipline: 100, recommendations: ['a']}});
  });

  it('formats indices, counts and day titles', () => {
    expect(indexValue(6.54)).toBe(6.5);
    expect(indexText(6.5)).toBe('6,5');
    expect(indexText(7)).toBe('7');
    expect(countsLine({diary: 3, habitsDone: 4, habitsScheduled: 5, tasks: 2, agents: 1, people: 0})).toBe('3 записи · 4/5 привычек · 2 задачи · 1 агент');
    const now = new Date(2026, 9, 25, 10);
    expect(dayTitle('2026-10-24', now)).toBe('Вчера, суббота 24 октября');
    expect(dayTitle('2026-10-25', now)).toBe('Сегодня, воскресенье 25 октября');
    expect(dayTitle('2025-12-31', now)).toBe('Среда 31 декабря 2025');
  });

  it('builds a two-week strip that marks analysed days', () => {
    const strip = twoWeeks('2026-10-24', ['2026-10-24', '2026-10-20', '2026-09-01']);
    expect(strip).toHaveLength(14);
    expect(strip[0].date).toBe('2026-10-11');
    expect(strip[13]).toMatchObject({date: '2026-10-24', has: true, day: 24});
    expect(strip.filter(day => day.has).map(day => day.date)).toEqual(['2026-10-20', '2026-10-24']);
  });

  it('waits for a slow generation by polling the stored day', async () => {
    let polls = 0;
    const api = {
      generate: () => Promise.reject(new Error('TIMEOUT')), regenerate: () => Promise.reject(new Error('TIMEOUT')),
      day: () => Promise.resolve(++polls < 3 ? {date: '2026-10-24', status: 'missing'} : ready(5)),
      dayPath: () => '', datesPath: () => '',
    };
    expect(await generateAndWait('2026-10-24', false, () => Promise.resolve(), api as never)).toMatchObject({status: 'ready'});
  });

  it('regenerate waits for a newer stamp than the stored one', async () => {
    let calls = 0;
    const api = {
      generate: () => Promise.reject(new Error('x')), regenerate: () => Promise.reject(new Error('TIMEOUT')),
      day: () => Promise.resolve(++calls <= 3 ? ready(1) : ready(2)),
      dayPath: () => '', datesPath: () => '',
    };
    const result = await generateAndWait('2026-10-24', true, () => Promise.resolve(), api as never);
    expect(result.status === 'ready' && result.analytics.generatedAt).toBe(2);
  });

  it('throws at once without a link or for a refused role instead of polling for minutes', async () => {
    const day = jest.fn();
    for (const code of ['NETWORK_UNCERTAIN', 'FORBIDDEN', 'DEVICE_ROLE_FORBIDDEN']) {
      const api = {generate: () => Promise.reject(Object.assign(new Error(code), {code})), regenerate: jest.fn(), day, dayPath: () => '', datesPath: () => ''};
      await expect(generateAndWait('d', false, () => Promise.resolve(), api as never)).rejects.toMatchObject({code});
    }
    expect(day).not.toHaveBeenCalled();
  });

  it('passes an explicit model error through', async () => {
    const api = {generate: () => Promise.resolve({date: 'd', status: 'error', error: 'Аналитика недоступна: нет модели'}), regenerate: jest.fn(), day: jest.fn(), dayPath: () => '', datesPath: () => ''};
    expect(await generateAndWait('d', false, () => Promise.resolve(), api as never)).toEqual({date: 'd', status: 'error', error: 'Аналитика недоступна: нет модели'});
  });
});

describe('D17 day strip and words', () => {
  const {dayHeadline, dayStrip, indexLevel, stripDepth} = require('../analytics');
  it('writes the header day in words', () => {
    const now = new Date(2026, 10, 20, 10);
    expect(dayHeadline('2026-11-20', now)).toBe('Сегодня, 20 ноября');
    expect(dayHeadline('2026-11-19', now)).toBe('Вчера, 19 ноября');
    expect(dayHeadline('2026-11-16', now)).toBe('Пн, 16 ноября');
    expect(dayHeadline('2025-12-31', now)).toBe('Ср, 31 декабря 2025');
  });
  it('builds a strip of 14 days per block, newest last, and grows until the chosen day is inside', () => {
    const strip = dayStrip('2026-11-20', 28, ['2026-11-20', '2026-10-30']);
    expect(strip).toHaveLength(28);
    expect(strip[27]).toMatchObject({date: '2026-11-20', has: true});
    expect(strip[0].date).toBe('2026-10-24');
    expect(strip.some((cell: {date: string; has: boolean}) => cell.date === '2026-10-30' && cell.has)).toBe(true);
    expect(stripDepth('2026-11-15', '2026-11-20', 1)).toBe(1);
    expect(stripDepth('2026-10-01', '2026-11-20', 1)).toBe(4);
  });
  it('says the level as a word, not a colour', () => {
    expect([indexLevel(8), indexLevel(5), indexLevel(2)]).toEqual(['высокий', 'средний', 'низкий']);
  });
});
