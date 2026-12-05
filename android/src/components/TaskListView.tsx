import React, {useMemo, useState} from 'react';
import {View} from 'react-native';
import {matchesFilter, searchTasks, sortTasksBy, taskCounts, type ProjectTask, type TaskFilter, type TaskSort} from '../gora/projects';
import {TaskFilterChips, TaskListTools} from './TaskList';

export const TASK_EMPTY: Record<TaskFilter, {title: string; detail: string}> = {
  all: {title: 'Задач пока нет', detail: 'Опишите работу в чате проекта — ассистент разобьёт её на задачи и раздаст агентам.'},
  waiting: {title: 'Никто не ждёт ответа', detail: 'Когда агенту понадобится ваше решение, задача появится здесь.'},
  running: {title: 'Сейчас никто не работает', detail: 'Запущенные и стоящие в очереди задачи будут здесь.'},
  done: {title: 'Готовых задач нет', detail: 'Результат завершённой задачи — краткий итог агента — виден прямо в списке.'},
  failed: {title: 'Ошибок нет', detail: 'Задачи, которые не удалось выполнить, можно повторить отсюда.'},
  cancelled: {title: 'Отменённых задач нет', detail: 'Остановленные вами задачи будут здесь.'},
};

/**
 * 2.0.0-beta.41 the state of a task list screen (filter chip, search words, sort order) and the resulting rows: filtered, searched,
 * sorted. Counts always cover all tasks, never the search, so the chips do not jump while typing.
 */
export function useTaskList(all: ProjectTask[], initialFilter: TaskFilter = 'all', projectOf?: (task: ProjectTask) => string | undefined) {
  const [filter, setFilter] = useState<TaskFilter>(initialFilter), [query, setQuery] = useState(''), [sort, setSort] = useState<TaskSort>('urgent');
  const counts = useMemo(() => taskCounts(all), [all]);
  const list = useMemo(() => sortTasksBy(searchTasks(all.filter(task => matchesFilter(task, filter)), query, projectOf), sort), [all, filter, query, sort, projectOf]);
  return {filter, setFilter, query, setQuery, sort, setSort, counts, list};
}
export type TaskListState = ReturnType<typeof useTaskList>;

/** Filter chips (every one, with its count), then search and sort. */
export function TaskListHeader({state, total}: {state: TaskListState; total: number}) {
  if (!total) return null;
  return <View>
    <View style={{paddingHorizontal: 16, paddingTop: 10, paddingBottom: 6}}><TaskFilterChips filter={state.filter} counts={state.counts} onChange={state.setFilter}/></View>
    <TaskListTools total={total} query={state.query} onQuery={state.setQuery} sort={state.sort} onSort={state.setSort}/>
  </View>;
}
