import {applyFilter, applyGrowthToggle, cleanMeta, countsLine, emptyLine, goalPercent, isLastDue, normalizeGrowth, scheduleText, todayMeta, type Growth, type GrowthGoal, type GrowthHabit} from '../growth';

const habit = (id: string, extra: Partial<GrowthHabit> = {}): GrowthHabit => ({id, name: id, color: null, dueToday: true, doneToday: false, streak: 0, week: [{date: '2026-10-24', weekday: 6, scheduled: true, done: false}], month: [false, false, false], scheduleDays: [0, 1, 2, 3, 4, 5, 6], reminderTime: null, paused: false, sortOrder: 0, ...extra});
const goal = (id: string, status: GrowthGoal['status'], habits: GrowthHabit[] = []): GrowthGoal => ({id, title: id, description: null, emoji: null, category: null, color: null, targetValue: null, currentValue: 0, unit: null, deadline: null, status, progressMode: 'habits', manualProgress: null, sortOrder: 0, completedAt: null, progress: null, nextStep: null, daysLeft: null, steps: {done: 0, total: 0}, milestoneCount: 0, linkCounts: {habit: habits.length, board_task: 0, reminder: 0}, habits});

const data: Growth = {
  goals: [goal('a', 'active', [habit('a1'), habit('a2', {paused: true})]), goal('p', 'paused', [habit('p1')]), goal('d', 'done'), goal('c', 'cancelled')],
  looseHabits: [habit('l1'), habit('l2', {paused: true})],
  today: {done: 0, total: 3},
};

describe('growth helpers (2.0.0-beta.18)', () => {
  it('filters by scope: active hides paused habits, paused gathers them, done = done + cancelled', () => {
    const active = applyFilter(data, 'active');
    expect(active.goals.map(item => item.id)).toEqual(['a']);
    expect(active.goals[0].habits.map(item => item.id)).toEqual(['a1']);
    expect(active.loose.map(item => item.id)).toEqual(['l1']);
    const paused = applyFilter(data, 'paused');
    expect(paused.goals.map(item => `${item.id}:${item.habits.map(h => h.id).join()}`)).toEqual(['a:a2', 'p:p1']);
    expect(paused.loose.map(item => item.id)).toEqual(['l2']);
    const done = applyFilter(data, 'done');
    expect(done.goals.map(item => item.id)).toEqual(['d', 'c']);
    expect(done.loose).toEqual([]);
  });
  it('writes one sentence for an empty scope and nothing otherwise', () => {
    expect(emptyLine('active', applyFilter(data, 'active'))).toBeNull();
    expect(emptyLine('paused', {goals: [], loose: []})).toMatch(/На паузе/);
    expect(emptyLine('done', {goals: [], loose: []})).toMatch(/Завершённых/);
    expect(emptyLine('active', {goals: [], loose: []})).toMatch(/цели/);
  });
  it('builds the meta line without zero parts', () => {
    expect(countsLine(3, 2)).toBe('3 цели · 2 привычки');
    expect(countsLine(1, 0)).toBe('1 цель');
    expect(countsLine(0, 5)).toBe('5 привычек');
    expect(countsLine(0, 0)).toBeNull();
  });
  it('builds the today line: nothing due → null, nothing done → «N на сегодня»', () => {
    expect(todayMeta({done: 0, total: 0})).toBeNull();
    expect(todayMeta({done: 0, total: 2})).toEqual({text: '2 на сегодня', fraction: 0});
    expect(todayMeta({done: 1, total: 2})).toEqual({text: '1 из 2 сегодня', fraction: .5});
    expect(todayMeta({done: 5, total: 2})).toEqual({text: '2 из 2 сегодня', fraction: 1});
  });
  it('labels schedules only when they carry information', () => {
    expect(scheduleText([0, 1, 2, 3, 4, 5, 6], null)).toBeNull();
    expect(scheduleText([], null)).toBeNull();
    expect(scheduleText([0, 1, 2, 3, 4, 5, 6], '08:00')).toBe('8:00');
    expect(scheduleText([1, 2, 3, 4, 5], null)).toBe('будни');
    expect(scheduleText([0, 6], '21:30')).toBe('выходные · 21:30');
    expect(scheduleText([1, 3, 5], '08:00')).toBe('пн, ср, пт · 8:00');
  });
  it('shows a percent only once a goal has moved', () => {
    expect(goalPercent(null)).toBeNull();
    expect(goalPercent(0)).toBeNull();
    expect(goalPercent(41.6)).toBe(42);
    expect(goalPercent(140)).toBe(100);
  });
  it('describes clean days with the next target', () => {
    expect(cleanMeta(0, 3, null)).toBe('первый день без срывов · до 3 дней');
    expect(cleanMeta(12, 14, null)).toBe('дней без срывов · до 14 дней');
    expect(cleanMeta(12, 14, 90)).toBe('дней без срывов · до 90 дней');
    expect(cleanMeta(100, 0, 90)).toBe('дней без срывов');
  });
  it('flips a habit optimistically everywhere it lives', () => {
    const next = applyGrowthToggle(data, 'a1');
    const flipped = next.goals[0].habits[0];
    expect(flipped.doneToday).toBe(true);
    expect(flipped.streak).toBe(1);
    expect(flipped.month[2]).toBe(true);
    expect(flipped.week[0].done).toBe(true);
    expect(next.today).toEqual({done: 1, total: 3});
    expect(applyGrowthToggle(next, 'a1').today.done).toBe(0);
  });
  it('knows when the last due habit is about to be ticked', () => {
    const almost: Growth = {...data, goals: [goal('a', 'active', [habit('a1', {doneToday: true})])], looseHabits: [habit('l1')], today: {done: 1, total: 2}};
    expect(isLastDue(almost, 'l1')).toBe(true);
    expect(isLastDue(almost, 'a1')).toBe(false);
    expect(isLastDue(data, 'a1')).toBe(false);
  });
  it('normalises a loose payload', () => {
    expect(normalizeGrowth(null)).toBeNull();
    const result = normalizeGrowth({goals: [{id: 'g', title: 'G', status: 'active', habits: [{id: 'h', name: ' x ', scheduleDays: [9, 1, 1]}]}], today: {}})!;
    expect(result.goals[0].habits[0]).toMatchObject({name: 'x', scheduleDays: [1], month: [], streak: 0});
    expect(result.looseHabits).toEqual([]);
    expect(result.today).toEqual({done: 0, total: 0});
  });
});
