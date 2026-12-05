import React, {useCallback, useState} from 'react';
import {ActivityIndicator, Pressable, StyleSheet, Text, View} from 'react-native';
import {call} from '../native';
import {writeFailureText} from '../gora/write-error';
import {palette} from '../theme';
import {ActionSheet, Chip, ChipRow, Icon, Pill, SearchField, type Tone, useToast} from '../ui';
import {useTaskActions} from './TaskActions';
import {TASK_FILTERS, TASK_SORTS, isRestarting, refreshProjects, statusOf, statusText, useRestarting, type ProjectTask, type TaskFilter, type TaskSort, type TaskStatus} from '../gora/projects';

const TONE: Record<TaskStatus, Tone> = {queued: 'neutral', running: 'accent', needs_input: 'warning', stalled: 'warning', done: 'success', failed: 'danger', cancelled: 'neutral'};

/** The status word of a task as a pill (a spinner in front of «В работе»). */
export function StatusPill({task}: {task: ProjectTask}) {
  useRestarting();
  const status = statusOf(task), starting = isRestarting(task);
  return <View style={s.pillBox}>
    {status === 'running' || starting ? <ActivityIndicator size="small" color={palette.accent} style={s.spin}/> : null}
    <Pill label={statusText(task)} tone={starting ? 'accent' : TONE[status]}/>
  </View>;
}

/** «Все · 9  Ждут ответа · 1  В работе · 0 …»: every chip is always there, with its count (a zero is not hidden, so the row never changes shape). */
export function TaskFilterChips({filter, counts, onChange}: {filter: TaskFilter; counts: Record<TaskFilter, number>; onChange: (filter: TaskFilter) => void}) {
  return <ChipRow>{TASK_FILTERS.map(item =>
    <Chip key={item.id} label={item.label} count={counts[item.id]} selected={filter === item.id} onPress={() => onChange(item.id)}/>)}</ChipRow>;
}

/** Search (from 7 tasks up, or while a query is typed) and the sort pick, shown above a task list. */
export function TaskListTools({total, query, onQuery, sort, onSort}: {total: number; query: string; onQuery: (value: string) => void; sort: TaskSort; onSort: (sort: TaskSort) => void}) {
  const [menu, setMenu] = useState(false);
  if (total < 2 && !query) return null;
  return <View style={s.tools}>
    {total > 6 || query ? <View style={s.toolSearch}><SearchField value={query} onChangeText={onQuery} placeholder="Найти задачу"/></View> : null}
    <Pressable accessibilityRole="button" accessibilityLabel={`Порядок: ${TASK_SORTS.find(item => item.id === sort)?.label}`} hitSlop={6} onPress={() => setMenu(true)} style={({pressed}) => [s.sort, pressed && {opacity: .6}]}>
      <Icon name="chevron-down" size={14} color={palette.muted}/><Text numberOfLines={1} style={s.sortText}>{TASK_SORTS.find(item => item.id === sort)?.label}</Text>
    </Pressable>
    <ActionSheet visible={menu} onClose={() => setMenu(false)} title="Порядок задач" actions={TASK_SORTS.map(item => ({label: item.label, selected: item.id === sort, onPress: () => onSort(item.id)}))}/>
  </View>;
}

/** Stop / retry / hide for one task, with the confirmations and toasts (the same routes the task chat menu uses). */
export function useTaskControls(onChanged?: () => void) {
  const toast = useToast();
  const changed = useCallback(() => {refreshProjects(); onChanged?.();}, [onChanged]);
  const actions = useTaskActions(changed);
  const confirm = actions.confirm;
  const stop = useCallback((task: ProjectTask) => confirm({title: 'Остановить задачу?', text: `«${task.title || 'Задача'}» прекратит работу; уже сделанное сохранится.`, confirm: 'Остановить задачу', danger: true, onConfirm: () => void (async () => {
    try {await call('projectOrchestrator.cancelTask', {taskId: task.id}, true); toast.show('Задача остановлена'); changed();}
    catch (failure) {toast.show(writeFailureText(failure), 'error');}
  })()}), [toast, changed, confirm]);
  return {stop, retry: actions.retry, dismiss: actions.dismiss, resolve: actions.resolve, sheet: actions.sheet, confirm};
}
export type TaskControls = ReturnType<typeof useTaskControls>;

const s = StyleSheet.create({
  pillBox: {flexDirection: 'row', alignItems: 'center', gap: 4},
  spin: {transform: [{scale: .7}], marginRight: -2},
  tools: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingBottom: 6},
  toolSearch: {flex: 1},
  sort: {flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 40, maxWidth: 170},
  sortText: {fontSize: 13.5, fontWeight: '600', color: palette.muted, flexShrink: 1},
});
