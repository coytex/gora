import {useCallback, useMemo, useRef} from 'react';
import {invalidate, useResource, type Resource} from '../../api';
import {errorText, rpcPath} from '../../native';
import {useToast} from '../../ui';
import {yesterday, analyticsApi, type DayResult} from '../../gora/analytics';
import {AGENDA_BACK_DAYS, type CalendarWire, type ReminderWire} from '../../gora/life';
import {modulePredicate, useModules} from '../../gora/modules';
import {agendaOf, buildTodayItems, scopeOverview, remindersOf, summaryLines, yesterdayLine, type SummaryLines, type TodayItem, type YesterdayLine} from '../../gora/home-today';
import {applyHabitToggle, normalizeOverview, toggleHabitLog, todayInput, type TodayOverview} from '../../gora/today';

const DAY = 86400000;
/** What a change elsewhere (a habit ticked, a reminder done, a task finished) reloads on Главная. */
export const DAY_TOPICS = ['habits', 'reminders', 'diary', 'tasks', 'people', 'goals'];

export type HomeToday = {
  overview: TodayOverview | null; items: TodayItem[]; summary: SummaryLines; yesterday: YesterdayLine; yesterdayDate: string;
  /** `loading`: nothing yet and still asking; `hidden`: everything failed or the role may not read; `ready`: draw the list (it may be empty). */
  state: 'loading' | 'hidden' | 'ready';
  toggle: (habitId: string) => Promise<void>; reload: () => void; reloadReminders: () => void;
};

/**
 * The day for Главная: today's overview (habits, ring, mood), the calendar agenda, reminders and yesterday's analysis, merged by `home-today.ts`.
 * `day` and `reminders` may be passed when the screen already reads them (no second request); otherwise the hook reads them itself. A missing
 * procedure or a failed read only leaves its part out. Polls once a minute while the screen is active.
 */
export function useHomeToday({active, readHub, now, day, reminders}: {active: boolean; readHub: boolean; now: Date; day?: Resource<TodayOverview>; reminders?: Resource<ReminderWire[]>}): HomeToday {
  const toast = useToast(), modules = useModules(), on = useMemo(() => modulePredicate(modules), [modules]);
  const calendarOn = on('calendar') || on('boards');
  const input = useMemo(() => todayInput(now), [now.getFullYear(), now.getMonth(), now.getDate()]); // eslint-disable-line react-hooks/exhaustive-deps
  const before = yesterday(now);
  const ownDay = useResource<TodayOverview>(readHub && !day ? rpcPath('diary.todayOverview', input) : null, {active, topics: DAY_TOPICS, cache: false, poll: 60000});
  const ownReminders = useResource<ReminderWire[]>(readHub && !reminders ? rpcPath('reminders.list', {}) : null, {active, topics: ['reminders'], cache: false, poll: 60000});
  const agendaRes = useResource<CalendarWire[]>(readHub && calendarOn ? rpcPath('calendar.entriesList', {from: input.startMs - AGENDA_BACK_DAYS * DAY, to: input.endMs}) : null, {active, topics: ['calendar', 'boards'], cache: false, poll: 60000});
  const analyticsRes = useResource<DayResult>(readHub && on('analytics') ? analyticsApi.dayPath(before) : null, {active, topics: ['analytics'], cache: false});
  const dayRes = day ?? ownDay, remindersRes = reminders ?? ownReminders;

  const overview = useMemo(() => scopeOverview(normalizeOverview(dayRes.data), on), [dayRes.data, on]);
  const agenda = useMemo(() => calendarOn ? agendaOf(agendaRes.data, input.startMs, on) : null, [agendaRes.data, input.startMs, on, calendarOn]);
  const list = useMemo(() => remindersOf(remindersRes.data), [remindersRes.data]);
  const minute = Math.floor(now.getTime() / 60000);
  const items = useMemo(() => buildTodayItems({agenda, reminders: list, habits: overview?.habits ?? [], now: minute * 60000}), [agenda, list, overview, minute]);
  const summary = useMemo(() => summaryLines({overview, agenda, itemCount: items.length, now: minute * 60000}), [overview, agenda, items.length, minute]);
  const yesterdayInfo = useMemo(() => on('analytics') ? yesterdayLine(analyticsRes.data, before) : null, [analyticsRes.data, before, on]);

  const reads = calendarOn ? [dayRes, remindersRes, agendaRes] : [dayRes, remindersRes];
  const state = !readHub ? 'hidden' : reads.some(read => read.data !== null) ? 'ready' : reads.some(read => read.loading) ? 'loading' : 'hidden';

  const pending = useRef(new Set<string>());
  const dayRef = useRef(dayRes); dayRef.current = dayRes;
  /** Optimistic: the habit is ticked at once (ring, streak), the server follows; a failure puts it back and says so. */
  const toggle = useCallback(async (habitId: string) => {
    const current = normalizeOverview(dayRef.current.data);
    if (!current || pending.current.has(habitId)) return;
    const flip = () => dayRef.current.setData(previous => previous ? applyHabitToggle(normalizeOverview(previous)!, habitId) : previous);
    pending.current.add(habitId); flip();
    try {await toggleHabitLog(habitId, current.date); invalidate('habits');}
    catch (failure) {flip(); toast.show(errorText(failure), 'error');}
    finally {pending.current.delete(habitId);}
  }, [toast]);
  const reload = useCallback(() => {void agendaRes.reload(); void analyticsRes.reload(); void ownDay.reload(); void ownReminders.reload();}, [agendaRes, analyticsRes, ownDay, ownReminders]);
  const reloadReminders = useCallback(() => void remindersRes.reload(), [remindersRes]);
  return {overview, items, summary, yesterday: yesterdayInfo, yesterdayDate: before, state, toggle, reload, reloadReminders};
}
