import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {call} from '../../native';
import {EnterRow, WorkingDot, useArrivals} from '../../motion';
import {palette} from '../../theme';
import {Button, LinkButton, ROLE_WRITE_DENIED, StateView, useToast} from '../../ui';
import {HairRow, SectionLabel, StatusDot} from '../../components/Rows';
import {ListSkeleton} from '../../components/Skeleton';
import {useTaskControls} from '../../components/TaskList';
import {TaskMenu} from '../../components/TaskMenu';
import {taskDot, taskLine, taskGroups} from '../../gora/attention';
import {backgroundLine, backgroundTitle, kindOf, queueLine, visibleBackground} from '../../gora/project-background';
import {isFailed, needsOwner, refreshProjects, statusOf, useRestarting, type ProjectTask} from '../../gora/projects';
import {isLocalId, useProviderNames} from '../../gora/provider-names';
import {writeFailureText} from '../../gora/write-error';
import type {BackgroundRun, TaskQueueInfo} from '../../gora/contracts';

export const DONE_SHOWN = 5;
export const DONE_STEP = 30;
export const QUEUE_LOOKUPS = 5;
export const TASKS_EMPTY = {title: 'Задач пока нет', text: 'Опишите работу в чате проекта: ассистент разобьёт её на задачи и раздаст агентам.'};

/** How many «Готово» rows show: five, then thirty more at a time; «Свернуть» goes back to five. */
export const doneShown = (total: number, pages: number) => Math.min(total, DONE_SHOWN + DONE_STEP * pages);

/** «Остановить» of a working row: a word, at once and without a dialog; the word becomes a small spinner while it goes. A phone that only reads sees it dimmed. */
function StopLink({title, busy, locked, onPress}: {title: string; busy: boolean; locked: boolean; onPress: () => void}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={`Остановить: ${title}`} accessibilityState={{disabled: locked, busy}} disabled={busy} hitSlop={4} onPress={onPress} style={[s.stop, locked && {opacity: .45}]}>
    {busy ? <ActivityIndicator size="small" color={palette.accent}/> : <Text numberOfLines={1} style={s.stopText}>Остановить</Text>}
  </Pressable>;
}

/** The queue lines of the first queued tasks (a lazy `queueInfo` per task, once per opening of the segment). */
export function useQueueInfo(tasks: ProjectTask[], active: boolean) {
  const [info, setInfo] = useState<Record<string, TaskQueueInfo | null>>({});
  const ids = useMemo(() => tasks.filter(task => statusOf(task) === 'queued').slice(0, QUEUE_LOOKUPS).map(task => task.id), [tasks]);
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!active) {asked.current.clear(); return;}
    let alive = true;
    for (const id of ids) {
      if (asked.current.has(id)) continue;
      asked.current.add(id);
      call<TaskQueueInfo | null>('projectOrchestrator.queueInfo', {taskId: id}).then(value => {if (alive) setInfo(previous => ({...previous, [id]: value}));}).catch(() => {if (alive) setInfo(previous => ({...previous, [id]: null}));});
    }
    return () => {alive = false;};
  }, [ids, active]);
  return info;
}

export type TasksPaneProps = {
  projectId: string; groups: ReturnType<typeof taskGroups>; background: BackgroundRun[]; queue: Record<string, TaskQueueInfo | null>; loading: boolean; error: string; refreshing: boolean;
  /** pull-to-refresh: reload and say whether the phone is offline */
  onReload: () => void; onOpen: (task: ProjectTask) => void; onOpenBackground: (run: BackgroundRun) => void; onChanged: () => void; onOpenChat: () => void; canAct: boolean;
  /** raised each time the owner taps «Задачи» while it is shown: the list goes back to the top */
  topSignal: number;
};

/**
 * B03 «Задачи»: «Ждут вас», «Работают» (each with a visible «Остановить»), «Фоновые» (only when something runs in the background) and «Готово».
 * A row opens the task's conversation; a long press offers the rest (open, resolve, retry, hide). Nothing is hidden behind a gesture that
 * a word cannot reach. Pull down to refresh; the empty project says what a task is and offers the chat.
 */
export function TasksPane({projectId, groups, background, queue, loading, error, refreshing, onReload, onOpen, onOpenBackground, onChanged, onOpenChat, canAct, topSignal}: TasksPaneProps) {
  const controls = useTaskControls(onChanged), toast = useToast();
  const [pages, setPages] = useState(0), [menu, setMenu] = useState<ProjectTask | null>(null), [stopping, setStopping] = useState<Record<string, boolean>>({});
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  useRestarting();
  useProviderNames(Object.values(groups).some(group => group.some(task => isLocalId(task.provider) || isLocalId(task.model))));
  useEffect(() => {if (topSignal > 0) scroll.current?.scrollTo({y: 0, animated: true});}, [topSignal]);
  const scope = `project-tasks:${projectId}`;
  const keys = useMemo(() => [...groups.waiting, ...groups.working].map(task => task.id), [groups]);
  const arrived = useArrivals(keys);
  const stop = useCallback(async (task: ProjectTask) => {
    if (!canAct) {toast.show(ROLE_WRITE_DENIED, 'error'); return;}
    setStopping(previous => ({...previous, [task.id]: true}));
    try {await call('projectOrchestrator.cancelTask', {taskId: task.id}, true); toast.show('Задача остановлена'); refreshProjects(); onChanged();}
    catch (failure) {toast.show(writeFailureText(failure), 'error');}
    finally {setStopping(previous => ({...previous, [task.id]: false}));}
  }, [canAct, toast, onChanged]);
  let order = 0;
  const row = (task: ProjectTask, index: number, group: 'waiting' | 'working') => {
    const status = statusOf(task), bad = isFailed(task), queued = status === 'queued';
    const line = group === 'working' && queued ? queueLine(queue[task.id]) : taskLine(task);
    const title = task.title || 'Задача';
    const dot = group === 'working' && status === 'running' ? <WorkingDot size={10}/> : <StatusDot kind={taskDot(task)} size={10}/>;
    const stoppable = group === 'working' && ['running', 'queued', 'stalled'].includes(status);
    return <EnterRow key={task.id} scope={scope} itemKey={task.id} index={order++} fresh={arrived.has(task.id)}>
      <HairRow first={index === 0} title={title} line={line} lineTone={bad ? 'danger' : group === 'waiting' && needsOwner(task) ? 'warning' : undefined} leading={dot} titleStrong={bad} lines={2} lineLines={2}
        label={`${title}. ${line}. Удерживайте для действий`} onPress={() => onOpen(task)} onLongPress={() => setMenu(task)}
        trailing={stoppable ? <StopLink title={title} busy={!!stopping[task.id]} locked={!canAct} onPress={() => void stop(task)}/> : undefined}/>
    </EnterRow>;
  };
  const shown = visibleBackground(background);
  const done = groups.done.slice(0, doneShown(groups.done.length, pages));
  const moreLabel = done.length < groups.done.length ? `Показать ещё ${Math.min(DONE_STEP, groups.done.length - done.length)}` : 'Свернуть';
  const none = !groups.waiting.length && !groups.working.length && !groups.done.length && !shown.length;
  return <ScrollView ref={scroll} style={s.fill} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onReload} colors={[palette.accent]} tintColor={palette.accent}/>}>
    {loading ? <View style={s.pad}><ListSkeleton count={4} rowHeight={56}/></View> : null}
    {error && !loading && (groups.waiting.length + groups.working.length + groups.done.length) ? <View accessibilityRole="alert" style={s.thin}><Text style={s.thinText}>Не удалось обновить</Text><Pressable accessibilityRole="button" accessibilityLabel="Повторить" hitSlop={8} onPress={onReload} style={s.thinAction}><Text style={s.thinLink}>Повторить</Text></Pressable></View> : null}
    {error && !loading && !groups.waiting.length && !groups.working.length && !groups.done.length ? <StateView icon="alert" title="Не удалось загрузить задачи" detail={error} action={<Button title="Повторить" icon="refresh" variant="secondary" onPress={onReload}/>}/> : null}
    {groups.waiting.length ? <View><SectionLabel title="Ждут тебя" count={groups.waiting.length}/>{groups.waiting.map((task, index) => row(task, index, 'waiting'))}</View> : null}
    {groups.working.length ? <View><SectionLabel title="Работают" count={groups.working.length}/>{groups.working.map((task, index) => row(task, index, 'working'))}</View> : null}
    {shown.length ? <View>
      <SectionLabel title="Фоновые" count={shown.length}/>
      {shown.map((run, index) => {
        const title = backgroundTitle(run), line = backgroundLine(run);
        return <HairRow key={run.runId} first={index === 0} icon="zap" title={title} line={line} lines={2} lineLines={2} label={`${kindOf(run) === 'shell' ? 'Оболочка' : kindOf(run) === 'monitor' ? 'Монитор' : 'Подагент'}: ${title}. ${line}`} onPress={() => onOpenBackground(run)}/>;
      })}
    </View> : null}
    {groups.done.length ? <View>
      <SectionLabel title="Готово" count={groups.done.length}/>
      {done.map((task, index) => <HairRow key={task.id} first={index === 0} title={task.title || 'Задача'} line={taskLine(task)} lines={2} lineLines={2} leading={<StatusDot kind={taskDot(task)} size={10}/>}
        label={`${task.title || 'Задача'}. ${taskLine(task)}. Удерживайте для действий`} onPress={() => onOpen(task)} onLongPress={() => setMenu(task)}/>)}
      {groups.done.length > DONE_SHOWN ? <Pressable accessibilityRole="button" accessibilityLabel={moreLabel} onPress={() => setPages(value => done.length < groups.done.length ? value + 1 : 0)} style={s.more}>
        <Text style={s.moreText}>{moreLabel}</Text></Pressable> : null}
    </View> : null}
    {!loading && !error && none ? <StateView icon="tasks" title={TASKS_EMPTY.title} detail={TASKS_EMPTY.text} action={<LinkButton title="Открыть чат" onPress={onOpenChat}/>}/> : null}
    {controls.sheet}
    <TaskMenu task={menu} controls={controls} onClose={() => setMenu(null)} open={onOpen} canAct={canAct} canStop={false}/>
  </ScrollView>;
}

const s = StyleSheet.create({
  fill: {flex: 1}, content: {paddingBottom: 48}, pad: {paddingHorizontal: 16},
  stop: {minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6},
  stopText: {fontSize: 14, fontWeight: '600', color: palette.accent},
  more: {minHeight: 48, justifyContent: 'center', paddingLeft: 16}, moreText: {fontSize: 14, fontWeight: '600', color: palette.accent},
  thin: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 36, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  thinText: {flex: 1, fontSize: 13, lineHeight: 18, color: palette.muted}, thinAction: {minHeight: 44, justifyContent: 'center'}, thinLink: {fontSize: 13, fontWeight: '600', color: palette.accent},
});
