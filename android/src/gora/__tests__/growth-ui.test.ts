import {activeEmpty, bestStreak, goalBar, goalRowLines, growthSubtitle, growthView, habitCountText, monthCells, progressLine, quitLine, quitProgress, quitStages, scheduleSentence, viewCount} from '../growth-ui';
import {normalizeGrowth, type Growth} from '../growth';

const habit = (id: string, extra: Record<string, unknown> = {}) => ({id, name: id, color: null, dueToday: true, doneToday: false, streak: 0, week: [], month: [], scheduleDays: [0, 1, 2, 3, 4, 5, 6], reminderTime: null, paused: false, sortOrder: 0, ...extra});
const goal = (id: string, extra: Record<string, unknown> = {}, habits: unknown[] = []) => ({id, title: id, description: null, emoji: null, category: null, color: null, targetValue: 30, currentValue: 12, unit: 'книг', deadline: null, status: 'active', progressMode: 'value', manualProgress: null, sortOrder: 0, completedAt: null,
  progress: 40, nextStep: null, daysLeft: 12, steps: {done: 0, total: 0}, milestoneCount: 0, linkCounts: {habit: habits.length, board_task: 0, reminder: 0}, habits, ...extra});
const data = (): Growth => normalizeGrowth({goals: [goal('g1', {}, [habit('a'), habit('b', {dueToday: false})]), goal('g2', {status: 'paused'}, [habit('c', {paused: true})]), goal('g3', {status: 'done', progress: 100})],
  looseHabits: [habit('d', {doneToday: true}), habit('e', {paused: true})], today: {done: 1, total: 2}})!;

describe('D13 growth view', () => {
  it('shows every habit of the day once, goals without nesting, the rest as other habits', () => {
    const view = growthView(data(), 'active');
    expect(view.today.map(item => item.id).sort()).toEqual(['a', 'd']);
    expect(view.goals.map(item => item.id)).toEqual(['g1']);
    expect(view.other.map(item => item.id)).toEqual(['b']);
    expect(view.allDone).toBe(false);
    expect(viewCount(view, 'active')).toBe(1);
  });
  it('lists paused goals and every paused habit, and finished goals only', () => {
    const paused = growthView(data(), 'paused');
    expect(paused.goals.map(item => item.id)).toEqual(['g2']);
    expect(paused.other.map(item => item.id).sort()).toEqual(['c', 'e']);
    expect(viewCount(paused, 'paused')).toBe(3);
    expect(growthView(data(), 'done').goals.map(item => item.id)).toEqual(['g3']);
  });
  it('knows when the day is all ticked and when the active tab is empty', () => {
    const ticked = normalizeGrowth({goals: [], looseHabits: [habit('d', {doneToday: true})], today: {done: 1, total: 1}})!;
    expect(growthView(ticked, 'active').allDone).toBe(true);
    expect(activeEmpty(growthView(normalizeGrowth({goals: [], looseHabits: [], today: {done: 0, total: 0}})!, 'active'), 0)).toBe(true);
    expect(activeEmpty(growthView(normalizeGrowth({goals: [], looseHabits: [], today: {done: 0, total: 0}})!, 'active'), 1)).toBe(false);
  });
  it('words the subtitle and the goal row without zeros', () => {
    expect(growthSubtitle(data(), 2)).toBe('3 цели · 7 привычек');
    expect(habitCountText(0)).toBeNull();
    expect(habitCountText(3)).toBe('3 привычки');
    const row = goalRowLines(data().goals[0]);
    expect(row.line).toBe('Прогресс 12 из 30 книг');
    expect(row.meta).toBe('осталось 12 дней · 2 привычки');
    expect(goalRowLines({...data().goals[0], nextStep: 'Выбрать три книги'}).line).toBe('Выбрать три книги');
    expect(progressLine({...data().goals[0], progress: 0})).toBeNull();
    expect(goalBar({progress: 0, status: 'active'})).toBeNull();
    expect(goalBar({progress: 40, status: 'active'})).toBe(40);
    expect(goalBar({progress: 100, status: 'done'})).toBeNull();
  });
});

describe('D13/D15 quitting a habit', () => {
  it('says days without a relapse and the line to the goal', () => {
    expect(quitLine({cleanDays: 12, goalDays: 90})).toBe('12 дней без срывов · цель 90');
    expect(quitLine({cleanDays: 0, goalDays: null})).toBe('Первый день без срывов');
    expect(quitProgress({cleanDays: 45, goalDays: 90})).toBe(50);
    expect(quitProgress({cleanDays: 45, goalDays: null})).toBeNull();
    expect(quitStages(31).map(item => item.passed)).toEqual([true, true, false, false]);
  });
});

describe('D15 the month grid', () => {
  it('marks done, missed, open and unscheduled days with a text label', () => {
    const cells = monthCells(new Set(['2026-11-19', '2026-11-17']), [1, 2, 3, 4, 5], '2026-11-20');
    expect(cells).toHaveLength(30);
    expect(cells[29]).toMatchObject({date: '2026-11-20', state: 'open', day: 20, label: '20 ноября, ещё не отмечено'});
    expect(cells[28]).toMatchObject({state: 'done', label: '19 ноября, выполнено'});
    expect(cells[27]).toMatchObject({date: '2026-11-18', state: 'missed', label: '18 ноября, пропуск'});
    expect(cells.find(cell => cell.date === '2026-11-15')).toMatchObject({state: 'off'});
  });
  it('counts the best run and writes the schedule sentence', () => {
    expect(bestStreak(new Set(['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-14', '2026-11-15']), '2026-11-20')).toBe(3);
    expect(scheduleSentence({days: 'Пн Ср Пт', reminder: '08:00', goal: 'Прочитать 24 книги'})).toBe('Пн Ср Пт · напоминание в 08:00 · цель: Прочитать 24 книги');
    expect(scheduleSentence({days: 'Каждый день'})).toBe('Каждый день');
  });
});
