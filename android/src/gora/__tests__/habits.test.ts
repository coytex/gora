import {EVERY_DAY, cleanLabel, habitState, normalizeTime, parseSchedule, scheduleLabel, shiftYmd, streakLabel, toGoodHabit, toggleWeekday, weekDots, weekdayOf, ymd} from '../habits';

describe('habits helpers (2.0.0-beta.15)', () => {
  it('parses schedules from arrays and JSON strings, falling back to every day', () => {
    expect(parseSchedule([5, 1, 1, 3])).toEqual([1, 3, 5]);
    expect(parseSchedule('[0,6]')).toEqual([0, 6]);
    expect(parseSchedule('garbage')).toEqual(EVERY_DAY);
    expect(parseSchedule([9, -1])).toEqual(EVERY_DAY);
    expect(parseSchedule(null)).toEqual(EVERY_DAY);
  });
  it('derives active / paused / archived', () => {
    expect(habitState({isActive: 1, archivedAt: null})).toBe('active');
    expect(habitState({isActive: 0, archivedAt: null})).toBe('paused');
    expect(habitState({isActive: 0, archivedAt: '2026-10-01T00:00:00.000Z'})).toBe('archived');
  });
  it('labels schedules in Russian', () => {
    expect(scheduleLabel(EVERY_DAY)).toBe('Каждый день');
    expect(scheduleLabel([1, 2, 3, 4, 5])).toBe('По будням');
    expect(scheduleLabel([0, 6])).toBe('По выходным');
    expect(scheduleLabel([1, 3, 5])).toBe('Пн, Ср, Пт');
    expect(scheduleLabel([0, 1])).toBe('Пн, Вс');
  });
  it('never empties a schedule when toggling', () => {
    expect(toggleWeekday([1, 2], 2)).toEqual([1]);
    expect(toggleWeekday([1], 1)).toEqual([1]);
    expect(toggleWeekday([1], 0)).toEqual([0, 1]);
  });
  it('handles YYYY-MM-DD without time zones', () => {
    expect(ymd(new Date(2026, 9, 24))).toBe('2026-10-24');
    expect(shiftYmd('2026-10-24', -6)).toBe('2026-10-18');
    expect(shiftYmd('2026-03-01', -1)).toBe('2026-02-28');
    expect(weekdayOf('2026-10-24')).toBe(6); // Saturday
  });
  it('builds the week dots oldest → today', () => {
    const dots = weekDots([{habitId: 'h', date: '2026-10-24'}, {habitId: 'h', date: '2026-10-22'}, {habitId: 'x', date: '2026-10-23'}], 'h', [1, 2, 3, 4, 5], '2026-10-24');
    expect(dots.map(dot => dot.date)).toEqual(['2026-10-18', '2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24']);
    expect(dots.map(dot => dot.done)).toEqual([false, false, false, false, true, false, true]);
    expect(dots.map(dot => dot.scheduled)).toEqual([false, true, true, true, true, true, false]);
    expect(dots[6].today).toBe(true);
  });
  it('marks a habit due today only when active and scheduled', () => {
    const wire = {id: 'h', name: ' Зарядка ', schedule: [1, 2, 3, 4, 5], streak: 3, completedToday: false, isActive: 1};
    expect(toGoodHabit(wire, '2026-10-23').dueToday).toBe(true);   // Friday
    expect(toGoodHabit(wire, '2026-10-24').dueToday).toBe(false);  // Saturday
    expect(toGoodHabit({...wire, isActive: 0}, '2026-10-23').dueToday).toBe(false);
    expect(toGoodHabit(wire, '2026-10-23').name).toBe('Зарядка');
  });
  it('normalises reminder times', () => {
    expect(normalizeTime('9:5')).toBe('09:05');
    expect(normalizeTime('21.30')).toBe('21:30');
    expect(normalizeTime('24:00')).toBeNull();
    expect(normalizeTime('abc')).toBeNull();
  });
  it('pluralises streak and clean-days labels', () => {
    expect(streakLabel(0)).toBe('Серия не начата');
    expect(streakLabel(1)).toBe('1 день подряд');
    expect(streakLabel(3)).toBe('3 дня подряд');
    expect(streakLabel(12)).toBe('12 дней подряд');
    expect(cleanLabel(0)).toBe('Первый день без срывов');
    expect(cleanLabel(21)).toBe('21 день без срывов');
  });
});
