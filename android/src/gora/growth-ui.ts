import {plural} from '../format';
import {deadlineLabel, progressCaption, type GoalSummary} from './goals';
import {allHabits, countsLine, type Growth, type GrowthFilter, type GrowthGoal, type GrowthHabit} from './growth';
import {cleanLabel, shiftYmd, ymdToDate, type BadHabit} from './habits';

/**
 * D13-D15 pure helpers. «Рост» draws one list: «Сегодня» (every habit of the day once, with or without a goal), «Цели» (a goal shows only
 * the count of its habits), «Другие привычки» (not for today, or paused; no nesting) and «Бросаю». All words here are facts, never a zero.
 */
export type GrowthView = {today: GrowthHabit[]; goals: GrowthGoal[]; other: GrowthHabit[]; allDone: boolean};
const byOrder = (a: GrowthHabit, b: GrowthHabit) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru');

/** Активные: running habits split by the day; На паузе: paused goals and every paused habit; Завершённые: finished goals only. */
export function growthView(data: Growth, filter: GrowthFilter): GrowthView {
  const habits = allHabits(data);
  if (filter === 'done') return {today: [], goals: data.goals.filter(goal => goal.status === 'done' || goal.status === 'cancelled'), other: [], allDone: false};
  if (filter === 'paused') return {today: [], goals: data.goals.filter(goal => goal.status === 'paused'), other: habits.filter(habit => habit.paused).sort(byOrder), allDone: false};
  const running = habits.filter(habit => !habit.paused);
  const today = running.filter(habit => habit.dueToday).sort(byOrder);
  return {today, goals: data.goals.filter(goal => goal.status === 'active'), other: running.filter(habit => !habit.dueToday).sort(byOrder), allDone: today.length > 0 && today.every(habit => habit.doneToday)};
}
/** The number on a segment: items the tab lists. */
export const viewCount = (view: GrowthView, filter: GrowthFilter) => view.goals.length + (filter === 'paused' ? view.other.length : 0);
/** «3 цели · 5 привычек» counts every habit the owner has, bad ones too. */
export const growthSubtitle = (data: Growth, badCount: number) => countsLine(data.goals.length, allHabits(data).length + badCount);
/** The active tab is empty when there is nothing at all to show. */
export const activeEmpty = (view: GrowthView, badCount: number) => !view.goals.length && !view.today.length && !view.other.length && badCount === 0;

/** «3 привычки» under a goal: the count only, the habits themselves live in the goal page. */
export const habitCountText = (count: number) => count > 0 ? `${count} ${plural(count, 'привычка', 'привычки', 'привычек')}` : null;
/** «Прогресс 12 из 30 книг»: the caption of the server's progress with «/» read aloud as «из». */
export function progressLine(goal: Pick<GoalSummary, 'progressMode' | 'currentValue' | 'targetValue' | 'unit' | 'manualProgress' | 'steps' | 'progress' | 'linkCounts'>): string | null {
  if (!goal.progress || goal.progress <= 0) return null;
  const caption = progressCaption(goal).replace(' / ', ' из ');
  return `Прогресс ${caption}`;
}
/** The two lines of a goal row: the next step or the progress, then the deadline in words and the habit count. */
export function goalRowLines(goal: GrowthGoal): {line: string | null; meta: string | null} {
  const deadline = goal.status === 'active' ? deadlineLabel(goal.daysLeft, goal.status)?.text ?? null : null;
  const meta = [deadline, habitCountText(goal.habits.length)].filter(Boolean).join(' · ');
  return {line: goal.nextStep ?? progressLine(goal), meta: meta || null};
}
/** The thin progress line only once there is progress (never «0%»). */
export const goalBar = (goal: Pick<GoalSummary, 'progress' | 'status'>): number | null => goal.status === 'done' || !goal.progress || goal.progress <= 0 ? null : Math.min(100, goal.progress);

/** «12 дней без срывов · цель 90»: the goal part only when the owner set one. */
export function quitLine(habit: Pick<BadHabit, 'cleanDays' | 'goalDays'>): string {
  return habit.goalDays ? `${cleanLabel(habit.cleanDays)} · цель ${habit.goalDays}` : cleanLabel(habit.cleanDays);
}
/** The line to the goal, 0-100; null without a goal. */
export const quitProgress = (habit: Pick<BadHabit, 'cleanDays' | 'goalDays'>): number | null => habit.goalDays && habit.goalDays > 0 ? Math.min(100, Math.round(habit.cleanDays / habit.goalDays * 100)) : null;
/** The stages of D15: 7, 30, 60, 90 days, passed ones ticked. */
export const QUIT_STAGES = [7, 30, 60, 90];
export const quitStages = (cleanDays: number) => QUIT_STAGES.map(days => ({days, passed: cleanDays >= days}));

/* ───────────── D15 the month ───────────── */
export type MonthCell = {date: string; day: number; state: 'done' | 'missed' | 'open' | 'off'; label: string};
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
export const dayWords = (date: string) => {const at = ymdToDate(date); return `${at.getDate()} ${MONTHS[at.getMonth()]}`;};
/**
 * The last `days` days, oldest first, today last. Done = filled, a missed scheduled day = outline, an unscheduled day = a dot, today not
 * yet marked = open. The label is the text of the cell for the screen reader: «12 ноября, выполнено» / «пропуск».
 */
export function monthCells(done: ReadonlySet<string>, schedule: number[], today: string, days = 30): MonthCell[] {
  return Array.from({length: days}, (_, index) => {
    const date = shiftYmd(today, index - (days - 1)), at = ymdToDate(date), scheduled = schedule.includes(at.getDay());
    const state: MonthCell['state'] = done.has(date) ? 'done' : !scheduled ? 'off' : date === today ? 'open' : 'missed';
    const word = state === 'done' ? 'выполнено' : state === 'off' ? 'не по расписанию' : state === 'open' ? 'ещё не отмечено' : 'пропуск';
    return {date, day: at.getDate(), state, label: `${dayWords(date)}, ${word}`};
  });
}
/** Columns of the grid: seven, five at 320 dp or a large font (D15). */
export const gridColumns = (narrow: boolean) => narrow ? 5 : 7;
/** «Пн Ср Пт · напоминание в 08:00 · цель: Прочитать 24 книги» without the missing parts. */
export function scheduleSentence(parts: {days: string; reminder?: string | null; goal?: string | null}): string {
  return [parts.days, parts.reminder ? `напоминание в ${parts.reminder}` : null, parts.goal ? `цель: ${parts.goal}` : null].filter(Boolean).join(' · ');
}
/** «лучшая 30»: the best run counted from the day marks. */
export function bestStreak(done: ReadonlySet<string>, today: string, back = 400): number {
  let best = 0, run = 0;
  for (let index = back; index >= 0; index--) {if (done.has(shiftYmd(today, -index))) {run += 1; if (run > best) best = run;} else run = 0;}
  return best;
}

/** D-21: the goal of a bad habit is 1–36500 whole days (the server's limit); `null` when the text is empty or fine. */
export function goalDaysError(text: string): string | null {
  const value = text.trim();
  if (!value) return null;
  if (!/^\d{1,5}$/.test(value)) return 'Целое число дней';
  const days = Number(value);
  return days >= 1 && days <= 36500 ? null : 'От 1 до 36500 дней';
}
