import React, {useMemo, useRef, useState} from 'react';
import {PixelRatio, RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {useMenu, useUndo} from '../../components/Manage';
import {HubHeader, useHubCollapse} from '../../components/HubHeader';
import {CheckCircle} from '../../components/CheckCircle';
import {SectionLabel} from '../../components/Rows';
import {ListSkeleton} from '../../components/Skeleton';
import {delayAfterSheet} from '../../components/Sheet';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {ROLE_WRITE_DENIED} from '../../components/NoAccess';
import {OFFLINE_CODES} from '../../gora/contracts';
import {errorCode, errorText} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {ActionSheet, Button, EnterRow, HairRow, Icon, IconButton, ProgressBar, ResourceView, Segmented, StateView, ui, useToast} from '../../ui';
import {isFinished, goalsApi, SCOPES, type GoalSummary} from '../../gora/goals';
import {isUnsupported} from '../../gora/today';
import {applyGrowthToggle, growthApi, normalizeGrowth, scheduleText, type Growth, type GrowthFilter, type GrowthGoal, type GrowthHabit} from '../../gora/growth';
import {activeEmpty, goalBar, goalRowLines, growthSubtitle, growthView, quitLine, quitProgress, viewCount} from '../../gora/growth-ui';
import {habitsApi, streakWord, toBadHabit, ymd, type BadHabit, type BadHabitWire, type Habit, type HabitDraft} from '../../gora/habits';
import {GoalScreen} from './GoalScreen';
import {HabitScreen} from './HabitScreen';
import {openGoalEditor} from './goals/GoalEditor';
import {GoalIcon} from './growth/GoalIcon';
import {HabitSheet} from './growth/HabitSheet';
import {GoalPickSheet} from './growth/GrowthSheets';

export {GoalIcon};
/** The editor of a habit wants its own `Habit` shape. */
const toHabit = (habit: GrowthHabit): Habit => ({id: habit.id, name: habit.name, type: 'good', color: habit.color, schedule: habit.scheduleDays, reminderTime: habit.reminderTime, state: habit.paused ? 'paused' : 'active', goalDays: null, sortOrder: habit.sortOrder});
const EMPTY: Record<GrowthFilter, {icon: 'sprout' | 'pause' | 'flag'; title: string; hint: string}> = {
  active: {icon: 'sprout', title: 'Целей и привычек пока нет', hint: 'Поставьте цель или заведите привычку.'},
  paused: {icon: 'pause', title: 'На паузе ничего нет', hint: 'Что отложите, подождёт здесь.'},
  done: {icon: 'flag', title: 'Завершённых целей пока нет', hint: 'Достигнутые цели соберутся здесь.'},
};

/**
 * D13 «Рост»: goals and habits in one hairline list, no cards, no flame, no confetti. «+» in the header offers «Цель» and «Привычка».
 * «Сегодня» lists every habit of the day once (a goal shows only «3 привычки»), «Другие привычки» the rest, «Бросаю» the ones being quit
 * with a word «Срыв». Ticks are optimistic and roll back with a toast; every long press has its twin in the accessibility actions.
 */
function GrowthBody() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), undo = useUndo(), menu = useMenu(), canWrite = useCanWrite('hub'), head = useHubCollapse();
  const today = ymd(new Date()); // the phone's local day: the server computes dueToday / doneToday for it
  const res = useResource<Growth>(growthApi.path(today), {active, topics: ['goals', 'habits'], cache: false});
  const badRes = useResource<BadHabitWire[]>(habitsApi.badPath(), {active, topics: ['habits'], cache: false});
  const [filter, setFilter] = useState<GrowthFilter>('active'), [hidden, setHidden] = useState<string[]>([]), [relapsing, setRelapsing] = useState<string | null>(null), [readOnly, setReadOnly] = useState(false);
  const [create, setCreate] = useState(false), [editor, setEditor] = useState<{habit: Habit | null; type: 'good' | 'bad'} | null>(null), [linking, setLinking] = useState<Habit | null>(null);
  const pending = useRef(new Set<string>());
  const writable = canWrite && !readOnly, narrow = PixelRatio.getFontScale() >= 1.3;

  const data = useMemo(() => {
    const raw = normalizeGrowth(res.data);
    if (!raw) return null;
    const keep = (habit: GrowthHabit) => !hidden.includes(habit.id);
    return {...raw, goals: raw.goals.filter(goal => !hidden.includes(goal.id)).map(goal => ({...goal, habits: goal.habits.filter(keep)})), looseHabits: raw.looseHabits.filter(keep)};
  }, [res.data, hidden]);
  const bad = useMemo(() => (badRes.data || []).map(toBadHabit).filter(habit => habit.state !== 'archived' && !hidden.includes(habit.id)), [badRes.data, hidden]);
  const view = useMemo(() => data ? growthView(data, filter) : null, [data, filter]);
  const quits = useMemo(() => filter === 'done' ? [] : bad.filter(habit => filter === 'active' ? habit.state === 'active' : habit.state === 'paused'), [bad, filter]);
  const counts = useMemo(() => SCOPES.map(item => ({...item, count: data ? viewCount(growthView(data, item.value), item.value) : 0})), [data]);
  const unsupported = !data && !!res.error && isUnsupported(res.error, res.status);
  const subtitle = data ? growthSubtitle(data, bad.length) ?? undefined : undefined;
  const later = (action: () => void) => setTimeout(action, delayAfterSheet() + 20);
  const refresh = () => invalidate('goals', 'habits');
  const reload = () => {void res.reload(); void badRes.reload();};
  /** A refused change: a viewer is told once and the page stops offering changes; no link says it in words. */
  const refused = (failure: unknown) => {
    if (/FORBIDDEN/.test(String((failure as {code?: string})?.code ?? ''))) {setReadOnly(true); toast.show(ROLE_WRITE_DENIED, 'error');}
    else if (OFFLINE_CODES.includes(errorCode(failure))) toast.show('Нет связи. Не сохранено', 'error'); else toast.show(errorText(failure), 'error');
  };
  const hide = (id: string) => setHidden(list => [...list, id]), unhide = (id: string) => setHidden(list => list.filter(item => item !== id));

  /* ───── habits ───── */
  async function toggle(habit: GrowthHabit) {
    if (!data || pending.current.has(habit.id)) return;
    const before = res.data;
    pending.current.add(habit.id);
    res.setData(previous => {const current = normalizeGrowth(previous); return current ? applyGrowthToggle(current, habit.id) : previous;});
    try {await habitsApi.logToggle(habit.id, today); invalidate('habits');}
    catch (failure) {res.setData(() => before); refused(failure);}
    finally {pending.current.delete(habit.id);}
  }
  async function saveHabit(draft: HabitDraft, habit: Habit | null) {
    if (habit) await habitsApi.update(habit.id, draft); else await habitsApi.create(draft);
    toast.show(habit ? 'Сохранено' : 'Привычка добавлена'); refresh();
  }
  const link = (habit: Habit, goalId: string | null) => {
    const from = data?.goals.find(goal => goal.habits.some(item => item.id === habit.id))?.id ?? null;
    if (from === goalId) return;
    const target = goalId ? data?.goals.find(goal => goal.id === goalId)?.title : null;
    growthApi.linkHabit(habit.id, goalId).then(() => {refresh(); undo.changed(target ? `Привязано к «${target}»` : 'Привычка отвязана', () => growthApi.linkHabit(habit.id, from), refresh);}).catch(refused);
  };
  const pause = (habit: Habit, paused: boolean) => habitsApi.setPaused(habit.id, paused).then(() => {refresh(); undo.changed(paused ? 'Привычка на паузе' : 'Привычка возобновлена', () => habitsApi.setPaused(habit.id, !paused), refresh);}).catch(refused);
  const archive = (habit: Habit) => habitsApi.archive(habit.id, true).then(() => {refresh(); undo.changed('Привычка в архиве', () => habitsApi.archive(habit.id, false), refresh);}).catch(refused);
  /** `habits.delete` is permanent on the server: hide now, delete only when the toast expires without «Отменить». */
  const removeHabit = (habit: Habit) => {hide(habit.id); undo.deferred(`привычка «${habit.name}»`, () => habitsApi.remove(habit.id), () => unhide(habit.id), () => {unhide(habit.id); refresh();});};
  const openHabit = (id: string) => nav.push(<HabitScreen habitId={id}/>);
  const habitItems = (habit: GrowthHabit) => {
    const plain = toHabit(habit), linked = !!data?.goals.some(goal => goal.habits.some(item => item.id === habit.id));
    return [
      {name: 'open', label: 'Открыть', icon: 'repeat' as const, run: () => openHabit(habit.id)},
      ...(writable ? [
        {name: 'edit', label: 'Редактировать', icon: 'edit' as const, run: () => later(() => setEditor({habit: plain, type: 'good'}))},
        ...(!habit.paused ? [{name: 'toggle', label: habit.doneToday ? 'Снять отметку' : 'Отметить сегодня', icon: 'check-circle' as const, run: () => void toggle(habit)}] : []),
        {name: 'pause', label: habit.paused ? 'Возобновить' : 'Пауза', icon: habit.paused ? 'play' as const : 'pause' as const, run: () => void pause(plain, !habit.paused)},
        linked ? {name: 'unlink', label: 'Отвязать', icon: 'close' as const, run: () => link(plain, null)} : {name: 'link', label: 'Привязать к цели…', icon: 'flag' as const, run: () => later(() => setLinking(plain))},
        {name: 'archive', label: 'В архив', icon: 'archive' as const, run: () => void archive(plain)},
        {name: 'delete', label: 'Удалить', icon: 'trash' as const, danger: true, run: () => removeHabit(plain)},
      ] : []),
    ];
  };
  const quitItems = (habit: BadHabit) => [
    {name: 'open', label: 'Открыть', icon: 'shield' as const, run: () => openHabit(habit.id)},
    ...(writable ? [
      {name: 'edit', label: 'Редактировать', icon: 'edit' as const, run: () => later(() => setEditor({habit, type: 'bad'}))},
      habit.state === 'active' ? {name: 'pause', label: 'Пауза', icon: 'pause' as const, run: () => void pause(habit, true)} : {name: 'pause', label: 'Возобновить', icon: 'play' as const, run: () => void pause(habit, false)},
      {name: 'archive', label: 'В архив', icon: 'archive' as const, run: () => void archive(habit)},
      {name: 'delete', label: 'Удалить', icon: 'trash' as const, danger: true, run: () => removeHabit(habit)},
    ] : []),
  ];
  const relapse = (habit: BadHabit) => {
    setRelapsing(habit.id);
    habitsApi.relapseAdd(habit.id).then(created => {refresh(); undo.changed('Срыв записан', () => habitsApi.relapseDelete(created.id), refresh);}).catch(refused).finally(() => setRelapsing(null));
  };

  /* ───── goals ───── */
  const setStatus = async (goal: GoalSummary, status: GoalSummary['status']) => {
    try {await goalsApi.update(goal.id, {status}); refresh(); if (status === 'paused' || status === 'active') undo.changed(status === 'paused' ? 'Цель на паузе' : 'Цель снова в работе', () => goalsApi.update(goal.id, {status: goal.status}), refresh);}
    catch (failure) {refused(failure);}
  };
  const removeGoal = async (goal: GoalSummary) => {
    hide(goal.id);
    try {await goalsApi.remove(goal.id); refresh(); undo.deleted(`цель «${goal.title}»`, () => goalsApi.restore(goal.id), () => {unhide(goal.id); refresh();});}
    catch (failure) {unhide(goal.id); refused(failure);}
  };
  const openGoal = (goal: GoalSummary) => nav.push(<GoalScreen goalId={goal.id}/>);
  const goalItems = (goal: GrowthGoal) => [
    {name: 'open', label: 'Открыть', icon: 'flag' as const, run: () => openGoal(goal)},
    ...(writable ? [
      {name: 'edit', label: 'Редактировать', icon: 'edit' as const, run: () => later(() => openGoalEditor(nav, goal, data?.goals ?? []))},
      ...(goal.status === 'active' ? [{name: 'pause', label: 'Пауза', icon: 'pause' as const, run: () => void setStatus(goal, 'paused')}] : goal.status === 'paused' ? [{name: 'resume', label: 'Возобновить', icon: 'play' as const, run: () => void setStatus(goal, 'active')}] : []),
      !isFinished(goal) ? {name: 'done', label: 'Готово', icon: 'check-circle' as const, run: () => void setStatus(goal, 'done')} : {name: 'reopen', label: 'Вернуть', icon: 'refresh' as const, run: () => void setStatus(goal, 'active')},
      {name: 'delete', label: 'Удалить', icon: 'trash' as const, danger: true, run: () => void removeGoal(goal)},
    ] : []),
  ];
  const menuOf = (title: string, items: {label: string; icon: never | string; danger?: boolean; run: () => void}[]) => menu.open(title, items.map(item => ({label: item.label, icon: item.icon as 'edit', danger: item.danger, onPress: item.run})));
  const actionsOf = (items: {name: string; label: string}[]) => items.map(({name, label}) => ({name, label}));
  const runner = (items: {name: string; run: () => void}[]) => (name: string) => items.find(item => item.name === name)?.run();

  /* ───── rows ───── */
  const habitRow = (habit: GrowthHabit, index: number, withCheck: boolean, scope: string) => {
    const items = habitItems(habit), schedule = scheduleText(habit.scheduleDays, habit.reminderTime);
    const streak = habit.streak > 0 ? streakWord(habit.streak) : null;
    const line = [narrow ? streak : null, habit.paused ? 'на паузе' : !withCheck ? schedule ?? 'Каждый день' : null].filter(Boolean).join(' · ') || undefined;
    return <EnterRow key={habit.id} index={index} scope={scope} itemKey={habit.id}>
      <HairRow first={index === 0} leading={withCheck ? <CheckCircle done={habit.doneToday} disabled={!writable || habit.paused} label={habit.doneToday ? `Снять отметку: ${habit.name}` : `Отметить сегодня: ${habit.name}`} onPress={() => void toggle(habit)}/> : <Icon name="repeat" size={22} color={palette.muted} strokeWidth={1.7}/>}
        title={habit.name} lines={2} line={line} lineLines={2} label={`${habit.name}${streak ? `. ${streak}` : ''}${habit.doneToday ? '. Отмечено' : ''}${habit.paused ? '. На паузе' : ''}`}
        trailing={!narrow && streak ? <View style={s.streak}><Icon name="zap" size={14} color={palette.muted}/><Text style={s.streakText}>{streak}</Text></View> : undefined}
        actions={actionsOf(items)} onAction={runner(items)} onPress={() => openHabit(habit.id)} onLongPress={() => menuOf(habit.name, items)}/>
    </EnterRow>;
  };
  const goalRow = (goal: GrowthGoal, index: number) => {
    const items = goalItems(goal), lines = goalRowLines(goal), bar = goalBar(goal), finished = isFinished(goal);
    const text = [lines.line, lines.meta].filter(Boolean).join('\n');
    return <EnterRow key={goal.id} index={index} scope="growth-goals" itemKey={goal.id}>
      <HairRow first={index === 0} leading={<GoalIcon emoji={goal.emoji} color={goal.color}/>} title={goal.title} titleStrong lines={2} line={text || undefined} lineLines={4} chevron
        label={`${goal.title}${lines.line ? `. ${lines.line}` : ''}${lines.meta ? `. ${lines.meta}` : ''}${goal.status === 'paused' ? '. На паузе' : ''}`}
        actions={actionsOf(items)} onAction={runner(items)} onPress={() => openGoal(goal)} onLongPress={() => menuOf(goal.title, items)}/>
      {bar !== null && !finished ? <View style={s.bar}><ProgressBar value={bar} color={palette.ink} height={3}/></View> : null}
    </EnterRow>;
  };
  const quitRow = (habit: BadHabit, index: number) => {
    const items = quitItems(habit), progress = quitProgress(habit), line = quitLine(habit);
    return <EnterRow key={habit.id} index={index} scope="growth-quit" itemKey={habit.id}>
      <HairRow first={index === 0} leading={<Icon name="shield" size={22} color={palette.muted} strokeWidth={1.7}/>} title={habit.name} titleStrong lines={2} line={habit.state === 'paused' ? `${line} · на паузе` : line} lineLines={2} label={`${habit.name}. ${line}`}
        trailing={writable && habit.state === 'active' ? <Button title="Срыв" variant="ghost" size="sm" loading={relapsing === habit.id} accessibilityLabel={`Записать срыв: ${habit.name}`} onPress={() => relapse(habit)}/> : undefined}
        actions={actionsOf(items)} onAction={runner(items)} onPress={() => openHabit(habit.id)} onLongPress={() => menuOf(habit.name, items)}/>
      {progress !== null && habit.state === 'active' ? <View style={s.bar}><ProgressBar value={progress} color={palette.ink} height={3}/></View> : null}
    </EnterRow>;
  };

  const empty = EMPTY[filter];
  const nothing = view ? (filter === 'active' ? activeEmpty(view, quits.length) : !view.goals.length && !view.other.length && !quits.length) : false;
  const showBody = !!data && !!view;
  return <View style={ui.screen}>
    <HubHeader title="Рост" subtitle={subtitle} back={nav.pop} collapsed={head.collapsed} actions={writable && !unsupported && !!data ? <IconButton name="plus" label="Создать" onPress={() => setCreate(true)}/> : undefined}/>
    {unsupported ? <StateView icon="refresh" title="Нужен свежий сервер Gora" detail="Обновите его в Настройки → О Gora."/> : <ResourceView fill res={res} what="рост" section="Рост" onBack={nav.pop} skeleton={<View style={ui.content}><ListSkeleton count={6} rowHeight={64}/></View>}>
      {() => showBody ? <ScrollView onScroll={head.onScroll} scrollEventThrottle={head.scrollEventThrottle} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={reload} colors={[palette.accent]} tintColor={palette.accent}/>}>
        <View style={s.segment}><Segmented value={filter} onChange={setFilter} options={counts}/></View>
        {nothing ? <StateView icon={empty.icon} title={empty.title} detail={empty.hint} action={filter === 'active' && writable ? <View style={s.emptyActions}><Button title="Поставить цель" onPress={() => openGoalEditor(nav, null, data!.goals)}/><Button title="Привычка" variant="secondary" onPress={() => setEditor({habit: null, type: 'good'})}/></View> : undefined}/> : <>
          {view!.today.length ? <View>
            <SectionLabel title="Сегодня" count={view!.today.length}/>
            {view!.today.map((habit, index) => habitRow(habit, index, true, 'growth-today'))}
            {view!.allDone ? <HairRow icon="check" title="На сегодня всё отмечено"/> : null}
          </View> : null}
          {view!.goals.length ? <View>
            <SectionLabel title="Цели" count={view!.goals.length}/>
            {view!.goals.map(goalRow)}
          </View> : null}
          {view!.other.length ? <View>
            <SectionLabel title="Другие привычки" count={view!.other.length}/>
            {view!.other.map((habit, index) => habitRow(habit, index, false, 'growth-other'))}
          </View> : null}
          {quits.length ? <View>
            <SectionLabel title="Бросаю" count={quits.length}/>
            {quits.map(quitRow)}
          </View> : null}
        </>}
      </ScrollView> : null}
    </ResourceView>}
    <ActionSheet visible={create} onClose={() => setCreate(false)} title="Создать" actions={[
      {label: 'Цель', icon: 'flag', onPress: () => later(() => openGoalEditor(nav, null, data?.goals ?? []))},
      {label: 'Привычка', icon: 'repeat', onPress: () => later(() => setEditor({habit: null, type: 'good'}))},
    ]}/>
    <HabitSheet visible={editor !== null} habit={editor?.habit ?? null} defaultType={editor?.type ?? 'good'} onClose={() => setEditor(null)} onSave={saveHabit}/>
    <GoalPickSheet visible={linking !== null} goals={(data?.goals ?? []).filter(goal => !isFinished(goal))} currentId={linking ? data?.goals.find(goal => goal.habits.some(item => item.id === linking.id))?.id ?? null : null} onClose={() => setLinking(null)}
      onPick={goalId => {const habit = linking; setLinking(null); if (habit) link(habit, goalId);}}/>
    {menu.sheet}
  </View>;
}

export function GrowthScreen() {return <ServiceGate area="hub" section="Рост"><GrowthBody/></ServiceGate>;}

const s = StyleSheet.create({
  content: {paddingBottom: 120}, segment: {paddingHorizontal: 16, paddingBottom: 8},
  streak: {flexDirection: 'row', alignItems: 'center', gap: 4}, streakText: {fontSize: 13, color: palette.muted},
  bar: {marginLeft: 68, marginRight: 16, marginTop: -6, marginBottom: 8},
  emptyActions: {flexDirection: 'row', gap: 8, flexWrap: 'wrap', justifyContent: 'center'},
});
