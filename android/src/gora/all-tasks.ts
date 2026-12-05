import {isFailed, isVisible, matchesFilter, needsOwner, searchTasks, sortTasksBy, statusText, taskCounts, type ProjectOverview, type ProjectTask, type TaskFilter} from './projects';
import {taskLine} from './attention';

/**
 * A03 «Все задачи»: the tasks of every project in one list, grouped by project (the groups with something to decide first), with chips
 * for the state, and a search from seven tasks. The rules live here so the screen only draws: which chips show, what a chip falls back
 * to when its tasks are gone, how the groups are ordered, what a row says.
 */
export const SEARCH_FROM = 7;
export const ALL_FILTERS: {id: TaskFilter; label: string}[] = [
  {id: 'all', label: 'Все'}, {id: 'waiting', label: 'Ждут ответа'}, {id: 'running', label: 'В работе'}, {id: 'done', label: 'Готово'}, {id: 'failed', label: 'Ошибки'}, {id: 'cancelled', label: 'Отменено'},
];
export type TaskCounts = Record<TaskFilter, number>;

/** «Все» always; the others only while they have tasks (no «Отменено 0»). */
export const visibleFilters = (counts: TaskCounts) => ALL_FILTERS.filter(item => item.id === 'all' || counts[item.id] > 0).map(item => ({value: item.id, label: item.label, count: counts[item.id]}));
/** The chip that is really selected: one whose tasks are all gone falls back to «Все». */
export const effectiveFilter = (filter: TaskFilter, counts: TaskCounts): TaskFilter => filter === 'all' || counts[filter] > 0 ? filter : 'all';

export type TaskGroup = {project: ProjectOverview; tasks: ProjectTask[]; urgent: boolean};
/** The visible tasks of every project that pass the chip and the search, most urgent first; groups that need the owner come first. */
export function groupTasks(projects: ProjectOverview[], filter: TaskFilter, query: string): TaskGroup[] {
  const nameOf = new Map<string, string>();
  const groups = projects.map(project => {
    project.tasks.forEach(task => nameOf.set(task.id, project.name));
    const tasks = sortTasksBy(searchTasks(project.tasks.filter(task => matchesFilter(task, filter)), query, task => nameOf.get(task.id)), 'urgent');
    return {project, tasks, urgent: tasks.some(task => needsOwner(task) || isFailed(task))};
  }).filter(group => group.tasks.length);
  return groups.sort((a, b) => Number(b.urgent) - Number(a.urgent));
}
export const allVisible = (projects: ProjectOverview[]): ProjectTask[] => projects.flatMap(project => project.tasks.filter(isVisible));
export const countsOf = (projects: ProjectOverview[]): TaskCounts => taskCounts(allVisible(projects));

/** «Ждёт ответа · …» / «В работе · Claude · 3 мин назад»: the state in words, then the reason or the model and the time. */
export function rowLine(task: ProjectTask): string {
  const detail = taskLine(task), state = statusText(task);
  if (needsOwner(task) || isFailed(task)) return detail && !detail.toLocaleLowerCase('ru-RU').startsWith(state.toLocaleLowerCase('ru-RU')) ? `${state} · ${detail}` : detail || state;
  return [state, detail].filter(Boolean).join(' · ');
}
