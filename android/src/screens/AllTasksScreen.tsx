import React, {useCallback, useMemo, useState} from 'react';
import {FlatList, RefreshControl, StyleSheet, Text, View} from 'react-native';
import {useNav, useScreenActive} from '../nav';
import {palette} from '../theme';
import {ErrorState, NoAccess, ScreenHeader, SearchField, ui} from '../ui';
import {useTaskControls} from '../components/TaskList';
import {HairRow, SectionLabel, StatusDot} from '../components/Rows';
import {TaskMenu} from '../components/TaskMenu';
import {SlidingChips} from '../components/SlidingChips';
import {ListSkeleton} from '../components/Skeleton';
import {taskDot} from '../gora/attention';
import {SEARCH_FROM, allVisible, countsOf, effectiveFilter, groupTasks, rowLine, visibleFilters} from '../gora/all-tasks';
import {TASK_EMPTY} from '../components/TaskListView';
import {EnterRow, useArrivals} from '../motion';
import {recheckAccess, useDeviceAccess} from '../gora/device-access';
import {useOverview, type ProjectTask, type TaskFilter} from '../gora/projects';
import {TaskChatScreen} from './chat/ChatScreens';

/** The header line of a task list: «ждут ответа 1 · в работе 2 · готово 5 · ошибок 1 · отменено 6» (a project's own list still uses it). */
export const taskSummary = (counts: Record<TaskFilter, number>) => [counts.waiting ? `ждут ответа ${counts.waiting}` : '', counts.running ? `в работе ${counts.running}` : '', counts.done ? `готово ${counts.done}` : '', counts.failed ? `ошибок ${counts.failed}` : '', counts.cancelled ? `отменено ${counts.cancelled}` : ''].filter(Boolean).join(' · ');

type Entry = {kind: 'label'; key: string; title: string} | {kind: 'task'; key: string; task: ProjectTask; first: boolean};
const SCOPE = 'all-tasks';

/**
 * A03 «Все задачи»: the tasks of every project in one list grouped by project (the ones that need you first), chips with numbers
 * (a chip with no tasks is not there), a search from seven tasks. A row is a dot, the title (two lines), «Состояние · модель, время»;
 * a tap opens the task's conversation, a long press the actions (A06). No order choice, no totals line.
 */
export function AllTasksScreen({initialFilter = 'all'}: {initialFilter?: TaskFilter}) {
  const nav = useNav(), active = useScreenActive(), access = useDeviceAccess();
  const readable = access.canRead('projects');
  const overview = useOverview(active && readable, 30000);
  const controls = useTaskControls(() => void overview.reload());
  const projects = overview.data ?? [];
  const counts = useMemo(() => countsOf(projects), [projects]);
  const [chosen, setChosen] = useState<TaskFilter>(initialFilter), [query, setQuery] = useState('');
  const filter = effectiveFilter(chosen, counts), total = counts.all;
  const groups = useMemo(() => groupTasks(projects, filter, query), [projects, filter, query]);
  const entries = useMemo<Entry[]>(() => groups.flatMap(group => [{kind: 'label', key: `g:${group.project.id}`, title: group.project.name} as Entry, ...group.tasks.map((task, index) => ({kind: 'task', key: task.id, task, first: index === 0}) as Entry)]), [groups]);
  const arrivals = useArrivals(allVisible(projects).map(task => task.id));
  const byId = useMemo(() => new Map(projects.flatMap(project => project.tasks.map(task => [task.id, project.name] as const))), [projects]);
  const [menu, setMenu] = useState<ProjectTask | null>(null);
  const open = useCallback((task: ProjectTask) => nav.push(<TaskChatScreen task={task} project={byId.get(task.id) ?? ''}/>), [nav, byId]);
  const live = menu ? allVisible(projects).find(task => task.id === menu.id) ?? menu : null;
  const refresh = () => void overview.reload();
  const failed = !!overview.error && !overview.data;
  const showTools = total >= SEARCH_FROM || !!query;
  const header = <View>
    {total ? <View style={s.chips}><SlidingChips options={visibleFilters(counts)} value={filter} onChange={setChosen}/></View> : null}
    {showTools ? <View style={s.search}><SearchField value={query} onChangeText={setQuery} placeholder="Найти задачу"/></View> : null}
    {overview.loading && !overview.data ? <ListSkeleton count={4} rowHeight={72}/> : null}
    {failed ? <ErrorState what="задачи" detail={overview.error} onRetry={refresh}/> : null}
  </View>;
  return <View style={ui.screen}>
    <ScreenHeader title="Все задачи" back={nav.pop}/>
    {!readable || overview.forbidden ? <NoAccess info={overview.forbidden ?? null} area="projects" section="Все задачи" onBack={nav.pop} onRecheck={async () => {await recheckAccess(); await overview.reload();}}/> :
    <FlatList data={entries} keyExtractor={entry => entry.key} keyboardShouldPersistTaps="handled" contentContainerStyle={s.content} initialNumToRender={12} windowSize={9}
      refreshControl={<RefreshControl refreshing={overview.refreshing} onRefresh={refresh} colors={[palette.accent]}/>}
      ListHeaderComponent={header}
      ListEmptyComponent={overview.data ? <Text style={s.empty}>{query ? 'Ничего не найдено' : TASK_EMPTY[filter].title}</Text> : undefined}
      renderItem={({item, index}) => item.kind === 'label' ? <SectionLabel title={item.title}/> :
        <EnterRow scope={SCOPE} itemKey={item.key} index={index} fresh={arrivals.has(item.key)}>
          <HairRow first={item.first} title={item.task.title || 'Задача'} lines={2} line={rowLine(item.task)} leading={<StatusDot kind={taskDot(item.task)} size={10}/>}
            label={`${item.task.title || 'Задача'}. ${rowLine(item.task)}${access.canWrite('projects') ? '. Удерживайте для действий' : ''}`} onPress={() => open(item.task)} onLongPress={() => setMenu(item.task)}/>
        </EnterRow>}/>}
    <TaskMenu task={live} controls={controls} canAct={access.canWrite('projects')} onClose={() => setMenu(null)} open={open}/>
    {controls.sheet}
  </View>;
}

const s = StyleSheet.create({
  content: {paddingBottom: 32},
  chips: {paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8},
  search: {paddingHorizontal: 16, paddingBottom: 6},
  empty: {fontSize: 15, lineHeight: 22, color: palette.muted, paddingHorizontal: 16, paddingVertical: 24, textAlign: 'center'},
});
