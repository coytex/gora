import {DUE_CHIPS, filterPeople, normalizePerson, personRight, personSecondLine, showPeopleSearch, sortPeople, type PersonRow} from '../people';
import {EMPTY_DAY, agendaDayTitle, cardButtons, endBeforeStart, entryWords, monthCellLabel, sourceOf} from '../calendar-ui';
import {MINE_HINT, boardLine, dueWords, memberKey, nextPosition, orderWithArchived, splitArchived} from '../boards';
import {effectiveMe} from '../board-me';
import {completedText, reminderLine, reminderSections, reminderSubtitle, snoozePresets, quickTimes, toReminder, type ReminderWire} from '../life';

const person = (id: string, name: string, extra: Partial<PersonRow> = {}) => normalizePerson({id, name, relationship: 'friend', ...extra});
const NOW = new Date(2026, 10, 20, 15, 0).getTime();

describe('D02 Досье', () => {
  it('shows the search only from eight people or when a query is typed', () => {
    expect(showPeopleSearch(7, '')).toBe(false);
    expect(showPeopleSearch(8, '')).toBe(true);
    expect(showPeopleSearch(3, ' Ан ')).toBe(true);
    expect(DUE_CHIPS).toBe(8);
  });
  it('finds by name, company, role, tag and kind of tie', () => {
    const list = [person('1', 'Анна Смирнова', {profile: JSON.stringify({work: {title: 'Дизайнер', company: 'Север'}}), tags: JSON.stringify(['сайт'])}), person('2', 'Борис', {relationship: 'family'})];
    expect(filterPeople(list, 'север').map(item => item.id)).toEqual(['1']);
    expect(filterPeople(list, 'дизайн').map(item => item.id)).toEqual(['1']);
    expect(filterPeople(list, 'сайт').map(item => item.id)).toEqual(['1']);
    expect(filterPeople(list, 'семья').map(item => item.id)).toEqual(['2']);
    expect(filterPeople(list, '')).toHaveLength(2);
  });
  it('writes the second line and the right column in words', () => {
    expect(personSecondLine(person('1', 'А', {profile: JSON.stringify({work: {title: 'Юрист', company: 'Право'}})}))).toBe('Юрист · Право');
    expect(personSecondLine(person('1', 'А', {lastInteraction: {type: 'call', happenedAt: new Date(NOW - 3 * 86400000).toISOString(), summary: ''}}))).toMatch(/^последнее: звонок, /);
    expect(personSecondLine(person('1', 'А'))).toBe('Друг');
    expect(personRight(person('1', 'А', {nextFollowUpAt: NOW - 1000}), NOW)).toEqual({text: 'пора связаться', due: true});
    expect(personRight(person('1', 'А'), NOW)).toEqual({text: '', due: false});
  });
  it('puts the people to contact first, then the most recent', () => {
    const list = [person('a', 'Анна', {lastContactAt: NOW}), person('b', 'Борис', {nextFollowUpAt: Date.now() - 86400000}), person('c', 'Вера', {lastContactAt: NOW + 1000})];
    expect(sortPeople(list).map(item => item.id)).toEqual(['b', 'c', 'a']);
  });
});

describe('D05/D06 Напоминания', () => {
  const wire = (id: string, hours: number, extra: Partial<ReminderWire> = {}): ReminderWire => ({id, title: id, notes: '', dueAt: new Date(NOW + hours * 3600000).toISOString(), status: 'open', source: 'user', ...extra} as ReminderWire);
  it('splits into Просрочено, Сегодня, Позже and says the numbers in the subtitle', () => {
    const open = [wire('a', -2), wire('b', 3), wire('c', 40)].map(toReminder);
    expect(reminderSections(open, NOW).map(section => [section.title, section.items.length])).toEqual([['Просрочено', 1], ['Сегодня', 1], ['Позже', 1]]);
    expect(reminderSubtitle(open, NOW)).toBe('Сегодня: 1 · просрочено 1');
    expect(reminderSubtitle([], NOW)).toBe('');
  });
  it('words the line with the repeat and offers three snooze presets and the quick times', () => {
    const item = toReminder(wire('r', 3, {rrule: 'FREQ=WEEKLY'}));
    expect(reminderLine(item, NOW)).toMatch(/^Сегодня, 18:00 · повтор: каждую неделю/);
    expect(snoozePresets(new Date(NOW)).map(preset => preset.label)).toEqual(['На 10 минут', 'На 1 час', 'До завтра 09:00']);
    expect(quickTimes(new Date(2026, 10, 20, 20, 0)).map(item => item.label)).toEqual(['Через час', 'Завтра в 09:00']);
    expect(quickTimes(new Date(2026, 10, 20, 10, 0)).map(item => item.label)).toEqual(['Через час', 'Сегодня в 19:00', 'Завтра в 09:00']);
  });
  it('says where a repeating reminder moved when it is done', () => {
    const before = toReminder(wire('r', 3, {rrule: 'FREQ=WEEKLY'})), after = toReminder(wire('r', 24 * 7 + 3, {rrule: 'FREQ=WEEKLY'}));
    expect(completedText(before, after)).toMatch(/^Готово — следующий раз перенесён на /);
    expect(completedText(toReminder(wire('p', 1)), null)).toBe('Готово');
  });
});

describe('D07/D08 Календарь', () => {
  it('titles the days of the agenda and the cells of the month for the screen reader', () => {
    const today = new Date(2026, 10, 20);
    expect(agendaDayTitle(today, today)).toBe('Сегодня, пятница, 20 ноября');
    expect(agendaDayTitle(new Date(2026, 10, 21), today)).toBe('Завтра');
    expect(agendaDayTitle(new Date(2026, 10, 23), today)).toMatch(/^Пн, 23 ноября/);
    expect(monthCellLabel(today, 3)).toBe('20 ноября, 3 события');
    expect(monthCellLabel(today, 0)).toBe('20 ноября');
    expect(EMPTY_DAY).toBe('В этот день ничего нет');
  });
  it('words a row without pills and tells where an event comes from', () => {
    expect(entryWords({kind: 'event', recurrence: 'FREQ=WEEKLY', alertMinutes: 15})).toEqual(['повторяется', 'за 15 минут']);
    expect(entryWords({kind: 'task', recurrence: '', alertMinutes: null})).toEqual(['Задача доски']);
    expect(sourceOf({kind: 'boardTask'})).toBe('board');
    expect(sourceOf({kind: 'event', source: 'android'})).toBe('phone');
    expect(sourceOf({kind: 'event'})).toBe('event');
  });
  it('gives each source the buttons it can honestly offer', () => {
    expect(cardButtons('event', true)).toEqual(['Изменить', 'Дублировать', 'Удалить']);
    expect(cardButtons('event', false)).toEqual(['Закрыть']);
    expect(cardButtons('board', true)).toEqual(['Открыть доску', 'Закрыть']);
    expect(cardButtons('phone', true)).toEqual(['Открыть в календаре', 'Закрыть']);
    expect(endBeforeStart(1000, 900)).toBe(true);
    expect(endBeforeStart(1000, null)).toBe(false);
  });
});

describe('D09/D10/D12 Доски', () => {
  it('words the board line and the due dates, overdue in words', () => {
    expect(boardLine({open: 12, done: 3, overdue: 3, dueToday: 0})).toBe('12 задач · 3 просрочено');
    expect(boardLine({open: 0, done: 0, overdue: 0, dueToday: 0})).toBe('Нет задач');
    expect(boardLine(undefined)).toBe('');
    const now = new Date(2026, 10, 20, 12);
    expect(dueWords(new Date(2026, 10, 20, 9).getTime(), now)).toEqual({text: 'сегодня', overdue: false});
    expect(dueWords(new Date(2026, 10, 21).getTime(), now)).toEqual({text: 'завтра', overdue: false});
    expect(dueWords(new Date(2026, 10, 18).getTime(), now)).toEqual({text: 'просрочено 2 дня', overdue: true});
    expect(dueWords(null, now)).toBeNull();
    expect(MINE_HINT).toBe('Укажите себя в участниках');
  });
  it('keeps the archive after the live boards in the order and appends a position', () => {
    expect(splitArchived([{id: 'a'}, {id: 'b', archivedAt: 1}])).toEqual({active: [{id: 'a'}], archived: [{id: 'b', archivedAt: 1}]});
    expect(orderWithArchived(['b', 'a'], ['z', 'a'])).toEqual(['b', 'a', 'z']);
    expect(nextPosition([{position: 2}, {position: 5}, {}])).toBe(6);
    expect(memberKey('Мария Иванова', 5)).toBe('local:мария-иванова:5');
  });
  it('«Мои» means the member the phone chose, else the one the server marks, else nobody', () => {
    const members = [{id: 'm1', isMe: 0}, {id: 'm2', isMe: 1}];
    expect(effectiveMe('m1', members)).toBe('m1');
    expect(effectiveMe(null, members)).toBe('m2');
    expect(effectiveMe('gone', members)).toBe('m2');
    expect(effectiveMe(null, [{id: 'm1', isMe: 0}])).toBeNull();
  });
});
