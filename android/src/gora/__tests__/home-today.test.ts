import {agendaOf, buildTodayItems, dateWithWeather, firstSentence, remindersOf, summaryLines, visibleToday, yesterdayLine, TODAY_SHOWN} from '../home-today';
import {normalizeOverview, type TodayOverview} from '../today';

const NOW = new Date(2026, 10, 20, 10, 0).getTime();
const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute).getTime();
const wire = [
  {kind: 'event', id: 'e-all', title: 'День рождения Веры', startAt: at(20, 0), allDay: 1},
  {kind: 'event', id: 'e-2', title: 'Созвон со студией', startAt: at(20, 14), allDay: 0},
  {kind: 'event', id: 'e-past', title: 'Планёрка', startAt: at(20, 8), allDay: 0},
  {kind: 'event', id: 'e-tomorrow', title: 'Врач', startAt: at(21, 9), allDay: 0},
  {kind: 'boardTask', id: 'c1', sourceId: 'c1', boardId: 'b1', title: 'Превью экранов', startAt: at(20, 0), completed: 0},
  {kind: 'boardTask', id: 'c2', sourceId: 'c2', boardId: 'b1', title: 'Старая карточка', startAt: at(18, 0), completed: 0},
];
const reminders = remindersOf([
  {id: 'r1', title: 'Оплатить хостинг', dueAt: at(20, 12), status: 'open'},
  {id: 'r2', title: 'Позвонить маме', dueAt: at(19, 22), status: 'open'},
  {id: 'r3', title: 'Завтрашнее', dueAt: at(21, 9), status: 'open'},
  {id: 'r4', title: 'Готовое', dueAt: at(20, 9), status: 'done'},
]);
const habit = (id: string, name: string, patch: object = {}) => ({id, name, dueToday: true, doneToday: false, streak: 0, ...patch});

describe('«На сегодня»: one merged list', () => {
  const items = buildTodayItems({agenda: agendaOf(wire, at(20, 0)), reminders, habits: [habit('h1', 'Читать', {doneToday: true, streak: 12}), habit('h2', 'Зарядка'), habit('h3', 'Не сегодня', {dueToday: false})], now: NOW});
  it('all-day first, then by time with overdue earliest, habits last (undone before done)', () => {
    expect(items.map(item => item.key)).toEqual(['card:c2', 'event:e-all', 'card:c1', 'reminder:r2', 'reminder:r1', 'event:e-2', 'habit:h2', 'habit:h1']);
  });
  it('leaves out finished reminders, tomorrow, an event that already started an hour ago and habits not due', () => {
    const keys = items.map(item => item.key);
    for (const gone of ['reminder:r3', 'reminder:r4', 'event:e-past', 'event:e-tomorrow', 'habit:h3']) expect(keys).not.toContain(gone);
  });
  it('says the kind in words, with the time on the right and overdue marked', () => {
    const by = (key: string) => items.find(item => item.key === key)!;
    expect(by('event:e-2')).toMatchObject({line: 'Событие', value: '14:00'});
    expect(by('event:e-all')).toMatchObject({value: 'весь день', allDay: true});
    expect(by('reminder:r1')).toMatchObject({line: 'Напоминание', value: '12:00', overdue: false});
    expect(by('reminder:r2')).toMatchObject({overdue: true});
    expect(by('reminder:r2').line).toMatch(/^Просрочено · вчера/);
    expect(by('card:c2')).toMatchObject({overdue: true});
    expect(by('card:c2').line).toMatch(/^Доска · просрочено/);
    expect(by('card:c1').line).toBe('Доска · срок сегодня');
    expect(by('habit:h1')).toMatchObject({line: 'Привычка · серия 12', done: true, habitId: 'h1'});
  });
  it('shows at most four rows and counts the rest for «Все N»', () => {
    expect(TODAY_SHOWN).toBe(4);
    const {rows, more} = visibleToday(items);
    expect(rows).toHaveLength(4); expect(more).toBe(4);
    expect(visibleToday(items.slice(0, 4))).toEqual({rows: items.slice(0, 4), more: 0});
  });
  it('an empty day is an empty list; no data at all is too', () => {
    expect(buildTodayItems({agenda: null, reminders: [], habits: [], now: NOW})).toEqual([]);
  });
});

const overview = (patch: Partial<TodayOverview> = {}): TodayOverview => normalizeOverview({date: '2026-11-20', weekday: 5, isWeekend: false, ownerName: 'Анна', weather: {place: 'Москва', temperatureC: 3.4, conditions: 'Облачно', minC: 1, maxC: 5, fetchedAt: 0},
  ring: {habits: {done: 1, total: 2}, tasks: {done: 1, total: 3}, reminders: {done: 1, total: 3}, done: 3, total: 8, pct: 38}, habits: [], ...patch} as Partial<TodayOverview>)!;

describe('«Сводка»', () => {
  const agenda = agendaOf(wire, at(20, 0));
  it('the mood line and «Сделано 3 из 8» from the real data', () => {
    expect(summaryLines({overview: overview(), agenda, itemCount: 5, now: NOW})).toEqual({mood: 'Сегодня ещё 2 события, ближайшее в 14:00', progress: 'Сделано 3 из 8'});
  });
  it('a birthday outranks the events; nothing done yet counts what lies ahead, never «0 из N»', () => {
    const quiet = overview({ring: {habits: {done: 0, total: 2}, tasks: {done: 0, total: 1}, reminders: {done: 0, total: 0}, done: 0, total: 3, pct: 0}, people: {followUps: [], birthdays: [{id: 'p', name: 'Вера', date: '', inDays: 0, turns: null}]}});
    expect(summaryLines({overview: quiet, agenda, itemCount: 5, now: NOW})).toEqual({mood: 'Сегодня день рождения: Вера', progress: 'Впереди 3 дела'});
  });
  it('a finished day says so once (the mood), without repeating it as progress', () => {
    const done = overview({ring: {habits: {done: 2, total: 2}, tasks: {done: 0, total: 0}, reminders: {done: 0, total: 0}, done: 2, total: 2, pct: 100}});
    expect(summaryLines({overview: done, agenda: null, itemCount: 0, now: NOW})).toEqual({mood: 'Всё на сегодня сделано', progress: null});
  });
  it('without the overview (an older server) the mood comes from the calendar and there is no progress', () => {
    expect(summaryLines({overview: null, agenda, itemCount: 5, now: NOW})).toEqual({mood: 'Сегодня ещё 2 события, ближайшее в 14:00', progress: null});
    expect(summaryLines({overview: null, agenda: null, itemCount: 2, now: NOW})).toEqual({mood: 'На сегодня 2 дела', progress: null});
    expect(summaryLines({overview: null, agenda: null, itemCount: 0, now: NOW})).toEqual({mood: null, progress: null});
  });
  it('the weather joins the date line when the overview has it', () => {
    expect(dateWithWeather(new Date(NOW), overview().weather)).toBe('Пятница, 20 ноября · +3°, облачно');
    expect(dateWithWeather(new Date(NOW), null)).toBe('Пятница, 20 ноября');
  });
});

describe('«Вчера: …»', () => {
  const ready = (summary: string) => ({date: '2026-11-19', status: 'ready', analytics: {date: '2026-11-19', generatedAt: 1, indices: {mood: 7, energy: 6, stress: 3, focus: 8}, discipline: 70, summary, recommendations: [], counts: {diary: 1, habitsDone: 1, habitsScheduled: 2, tasks: 0, agents: 0, people: 0}}});
  it('the first sentence of a ready analysis', () => {
    expect(yesterdayLine(ready('Спокойный день, много сделано. Вечером устал.'), '2026-11-19')).toEqual({kind: 'ready', text: 'Спокойный день, много сделано.'});
    expect(firstSentence('Без точки в конце')).toBe('Без точки в конце');
    expect(firstSentence(`${'слово '.repeat(60)}.`).length).toBeLessThanOrEqual(141);
  });
  it('not collected yet is a quiet link; an empty day, an error, a missing answer or garbage is nothing', () => {
    expect(yesterdayLine({date: 'x', status: 'missing'}, '2026-11-19')).toEqual({kind: 'make'});
    expect(yesterdayLine({date: 'x', status: 'empty'}, '2026-11-19')).toBeNull();
    expect(yesterdayLine({date: 'x', status: 'error', error: 'модель молчит'}, '2026-11-19')).toBeNull();
    expect(yesterdayLine(null, '2026-11-19')).toBeNull();
    expect(yesterdayLine('мусор', '2026-11-19')).toBeNull();
  });
});
