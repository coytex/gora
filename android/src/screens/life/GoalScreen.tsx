import React, {useMemo, useState} from 'react';
import {Pressable, RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {ArrowOrderSheet} from '../../components/ArrowOrder';
import {CheckCircle} from '../../components/CheckCircle';
import {useMenu, useUndo} from '../../components/Manage';
import {SectionLabel} from '../../components/Rows';
import {ListSkeleton} from '../../components/Skeleton';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {delayAfterSheet} from '../../components/Sheet';
import {ROLE_WRITE_DENIED} from '../../components/NoAccess';
import {OFFLINE_CODES} from '../../gora/contracts';
import {longDate, relative, shortDate} from '../../format';
import {errorCode, errorText, rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {HairRow, Icon, IconButton, ProgressBar, ResourceView, ScreenHeader, ui, useToast} from '../../ui';
import {LINK_LABEL, STATUS_LABEL, eventLabel, goalsApi, isFinished, progressCaption, type GoalDetail, type Milestone} from '../../gora/goals';
import {streakWord} from '../../gora/habits';
import {toMs} from './shared';
import {openGoalEditor} from './goals/GoalEditor';
import {LinkPickerSheet} from './goals/LinkPicker';
import {GoalIcon} from './growth/GoalIcon';
import {NoteSheet, ProgressSheet, StepSheet} from './growth/GrowthSheets';
import {HabitScreen} from './HabitScreen';
import {RemindersScreen} from './RemindersScreen';
import {BoardsScreen} from './BoardsScreens';

/**
 * D14 «Цель»: one inner page (sans title in the header, no big duplicate title). The sections are quiet lists with a word on the right:
 * Зачем, Прогресс («Изменить»), Шаги («Добавить», order in «⋯»), Привычки and Связано («Связать»), Заметки («Записать»), История (folded).
 * Steps are checked with a circle; a deleted step, note or link is hidden at once and sent only when «Отменить» is not tapped.
 */
function GoalBody({goalId}: {goalId: string}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), menu = useMenu(), undo = useUndo(), canWrite = useCanWrite('hub');
  const res = useResource<GoalDetail>(rpcPath('goals.get', {id: goalId}), {active, topics: ['goals'], cache: false});
  const [progress, setProgress] = useState(false), [step, setStep] = useState<Milestone | 'new' | null>(null), [ordering, setOrdering] = useState(false), [linking, setLinking] = useState<'habit' | 'board_task' | null>(null), [noting, setNoting] = useState(false);
  const [history, setHistory] = useState(false), [whole, setWhole] = useState(false), [hidden, setHidden] = useState<string[]>([]), [readOnly, setReadOnly] = useState(false);
  const writable = canWrite && !readOnly;
  const goal = useMemo(() => res.data ? {...res.data, milestones: res.data.milestones.filter(item => !hidden.includes(item.id)), events: res.data.events.filter(event => !hidden.includes(event.id)), links: res.data.links.filter(link => !hidden.includes(link.id))} : null, [res.data, hidden]);
  const linked = useMemo(() => new Set((goal?.links ?? []).map(link => link.targetId)), [goal?.links]);
  const later = (action: () => void) => setTimeout(action, delayAfterSheet() + 20);
  const hide = (id: string) => setHidden(list => [...list, id]), unhide = (id: string) => setHidden(list => list.filter(item => item !== id));
  const refused = (failure: unknown) => {
    if (/FORBIDDEN/.test(String((failure as {code?: string})?.code ?? ''))) {setReadOnly(true); toast.show(ROLE_WRITE_DENIED, 'error');}
    else if (OFFLINE_CODES.includes(errorCode(failure))) toast.show('Нет связи. Не сохранено', 'error'); else toast.show(errorText(failure), 'error');
  };
  const saved = () => {invalidate('goals'); void res.reload();};
  const run = async (work: () => Promise<unknown>, text?: string) => {try {await work(); if (text) toast.show(text); saved();} catch (failure) {refused(failure);}};
  const setStatus = (status: GoalDetail['status']) => goal && run(() => goalsApi.update(goal.id, {status}), status === 'paused' ? 'Цель на паузе' : status === 'active' ? 'Цель снова в работе' : status === 'done' ? 'Цель достигнута' : undefined);
  const removeGoal = async () => {
    if (!goal) return;
    const victim = goal;
    try {await goalsApi.remove(victim.id); invalidate('goals'); nav.pop(); undo.deleted(`цель «${victim.title}»`, () => goalsApi.restore(victim.id), () => invalidate('goals'));}
    catch (failure) {refused(failure);}
  };
  const toggleStep = (item: Milestone) => run(() => goalsApi.milestoneUpdate(item.id, {done: !item.done}));
  const removeStep = (item: Milestone) => {hide(item.id); undo.deferred(`шаг «${item.title}»`, () => goalsApi.milestoneDelete(item.id).then(() => invalidate('goals')), () => unhide(item.id), () => void res.reload());};
  const removeNote = (id: string, body: string) => {hide(id); undo.deferred('заметка', () => goalsApi.noteDelete(id), () => unhide(id), () => void res.reload()); void body;};
  const unlink = (id: string, title: string) => {hide(id); undo.deferred(`связь «${title}»`, () => goalsApi.unlink(id), () => unhide(id), () => void res.reload());};
  const openMenu = () => goal && menu.open(goal.title, [
    {label: 'Редактировать', icon: 'edit', onPress: () => later(() => openGoalEditor(nav, goal, [], () => saved()))},
    goal.status === 'active' ? {label: 'Пауза', icon: 'pause', onPress: () => void setStatus('paused')} : goal.status === 'paused' ? {label: 'Возобновить', icon: 'play', onPress: () => void setStatus('active')} : null,
    !isFinished(goal) ? {label: 'Готово', icon: 'check-circle', onPress: () => void setStatus('done')} : {label: 'Вернуть в работу', icon: 'refresh', onPress: () => void setStatus('active')},
    {label: 'Удалить', icon: 'trash', danger: true, onPress: () => void removeGoal()},
  ]);
  const stepMenu = (item: Milestone) => menu.open(item.title, [
    {label: 'Переименовать / срок', icon: 'edit', onPress: () => later(() => setStep(item))},
    {label: item.done ? 'Вернуть' : 'Выполнить', icon: 'check-circle', onPress: () => void toggleStep(item)},
    {label: 'Удалить', icon: 'trash', danger: true, onPress: () => removeStep(item)},
  ]);
  const word = (label: string, on: () => void, name: string) => writable ? <Pressable accessibilityRole="button" accessibilityLabel={`${name}: ${label}`} hitSlop={10} onPress={on} style={s.word}><Text style={s.wordText}>{label}</Text></Pressable> : undefined;
  const ofKind = (kind: 'habit' | 'other') => (goal?.links ?? []).filter(link => (link.kind === 'habit') === (kind === 'habit'));
  const subtitle = goal ? [goal.category, goal.deadline ? `до ${shortDate(toMs(goal.deadline))}` : null].filter(Boolean).join(' · ') || STATUS_LABEL[goal.status] : undefined;
  const open = (link: GoalDetail['links'][number]) => link.kind === 'habit' ? nav.push(<HabitScreen habitId={link.targetId}/>) : link.kind === 'reminder' ? nav.push(<RemindersScreen/>) : nav.push(<BoardsScreen/>);
  const linkMenu = (link: GoalDetail['links'][number]) => menu.open(link.title, [{label: 'Открыть', icon: 'link', onPress: () => open(link)}, ...(writable ? [{label: 'Отвязать', icon: 'close' as const, danger: true, onPress: () => unlink(link.id, link.title)}] : [])]);
  const linkRow = (link: GoalDetail['links'][number], index: number) => <HairRow key={link.id} first={index === 0} icon={link.kind === 'habit' ? 'repeat' : link.kind === 'reminder' ? 'bell' : 'kanban'} title={link.title} lines={2}
    line={link.missing ? 'удалено' : link.kind === 'habit' ? [link.streak ? streakWord(link.streak) : null, link.doneToday ? 'сегодня отмечено' : null].filter(Boolean).join(' · ') || undefined : link.status === 'done' ? 'сделано' : link.status === 'open' ? 'в работе' : undefined}
    label={`${LINK_LABEL[link.kind].one}: ${link.title}`} actions={[{name: 'open', label: 'Открыть'}, ...(writable ? [{name: 'unlink', label: 'Отвязать'}] : [])]} onAction={name => name === 'open' ? open(link) : unlink(link.id, link.title)}
    onPress={() => open(link)} onLongPress={() => linkMenu(link)}/>;
  const notes = goal?.events.filter(event => event.kind === 'note') ?? [], events = goal?.events.filter(event => event.kind !== 'note') ?? [];
  const done = goal?.milestones.filter(item => item.done).length ?? 0;
  return <View style={ui.screen}>
    <ScreenHeader title={goal?.title ?? 'Цель'} subtitle={subtitle} back={nav.pop} action={goal && writable ? <IconButton name="more" label="Действия с целью" onPress={openMenu}/> : undefined}/>
    <ResourceView fill res={res} what="цель" section="Рост" onBack={nav.pop} skeleton={<View style={ui.content}><ListSkeleton count={5} rowHeight={80}/></View>}>
      {() => goal ? <ScrollView contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={() => void res.reload()} colors={[palette.accent]} tintColor={palette.accent}/>}>
        {goal.description || goal.emoji ? <View style={s.why}>
          {goal.emoji ? <GoalIcon emoji={goal.emoji} color={goal.color} size={44}/> : null}
          <View style={ui.grow}>
            {goal.description ? <Text numberOfLines={whole ? undefined : 3} style={s.whyText}>{goal.description}</Text> : null}
            {goal.description && goal.description.length > 140 && !whole ? <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setWhole(true)}><Text style={s.wordText}>Показать полностью</Text></Pressable> : null}
          </View>
        </View> : null}

        <SectionLabel title="Прогресс" right={goal.progressMode !== 'steps' && goal.progressMode !== 'habits' && goal.status !== 'done' ? word('Изменить', () => setProgress(true), 'Прогресс') : undefined}/>
        <View style={s.block}>
          {goal.status === 'done' ? <Text style={s.body}>Достигнута{goal.completedAt ? ` · ${longDate(toMs(goal.completedAt))}` : ''}</Text> : <>
            <Text style={s.body}>{progressCaption(goal)}{goal.progress ? ` · ${Math.round(goal.progress)}%` : ''}</Text>
            {goal.progress && goal.progress > 0 ? <View style={{marginTop: 8}}><ProgressBar value={goal.progress} color={palette.ink} height={4}/></View> : null}
            {goal.nextStep ? <Text style={s.next}>Дальше: {goal.nextStep}</Text> : null}
          </>}
        </View>

        <SectionLabel title="Шаги" count={goal.milestones.length || undefined} right={<View style={s.rightRow}>
          {goal.milestones.length ? <Text style={s.counter}>{done} из {goal.milestones.length}</Text> : null}
          {writable && goal.milestones.length > 1 ? <IconButton name="more" label="Шаги: действия" size={36} onPress={() => menu.open('Шаги', [{label: 'Порядок', icon: 'grip', onPress: () => later(() => setOrdering(true))}])}/> : null}
          {word('Добавить', () => setStep('new'), 'Шаги')}
        </View>}/>
        {goal.milestones.length ? goal.milestones.map((item, index) => {
          const due = toMs(item.dueDate);
          return <HairRow key={item.id} first={index === 0} leading={<CheckCircle size={26} done={!!item.done} disabled={!writable} label={item.done ? `Вернуть шаг: ${item.title}` : `Выполнить шаг: ${item.title}`} onPress={() => void toggleStep(item)}/>}
            title={item.title} lines={2} line={due !== null && !item.done ? `к ${longDate(due)}` : undefined} label={`${item.title}${item.done ? '. Выполнен' : ''}`}
            actions={writable ? [{name: 'edit', label: 'Переименовать / срок'}, {name: 'toggle', label: item.done ? 'Вернуть' : 'Выполнить'}, {name: 'delete', label: 'Удалить'}] : undefined}
            onAction={name => name === 'edit' ? setStep(item) : name === 'toggle' ? void toggleStep(item) : removeStep(item)} onPress={writable ? () => setStep(item) : undefined} onLongPress={writable ? () => stepMenu(item) : undefined}/>;
        }) : <Text style={s.none}>Разбейте цель на шаги: первый открытый станет подсказкой «Дальше».</Text>}

        <SectionLabel title="Привычки" count={ofKind('habit').length || undefined} right={word('Связать', () => setLinking('habit'), 'Привычки')}/>
        {ofKind('habit').length ? ofKind('habit').map(linkRow) : <Text style={s.none}>Привычек пока нет.</Text>}

        <SectionLabel title="Связано" count={ofKind('other').length || undefined} right={word('Связать', () => setLinking('board_task'), 'Связано')}/>
        {ofKind('other').length ? ofKind('other').map(linkRow) : <Text style={s.none}>Задачи досок и напоминания, которые двигают эту цель.</Text>}

        <SectionLabel title="Заметки" count={notes.length || undefined} right={word('Записать', () => setNoting(true), 'Заметки')}/>
        {notes.length ? notes.map((note, index) => <HairRow key={note.id} first={index === 0} icon="notebook-pen" title={note.body ?? 'Заметка'} lines={4} line={relative(toMs(note.createdAt))}
          actions={writable ? [{name: 'delete', label: 'Удалить'}] : undefined} onAction={() => removeNote(note.id, note.body ?? '')} onLongPress={writable ? () => menu.open(undefined, [{label: 'Удалить', icon: 'trash', danger: true, onPress: () => removeNote(note.id, note.body ?? '')}]) : undefined}/>) : <Text style={s.none}>Мысли по ходу: что получается, что мешает.</Text>}

        {events.length ? <>
          <SectionLabel title="История" right={<Pressable accessibilityRole="button" accessibilityState={{expanded: history}} hitSlop={10} onPress={() => setHistory(value => !value)} style={s.word}><Text style={s.wordText}>{history ? 'Свернуть' : `Все ${events.length}`}</Text></Pressable>}/>
          {history ? events.map((event, index) => <HairRow key={event.id} first={index === 0} icon="clock" title={eventLabel(event, goal.unit)} lines={2} line={relative(toMs(event.createdAt))}/>) : null}
        </> : null}
      </ScrollView> : null}
    </ResourceView>
    {goal ? <>
      <ProgressSheet visible={progress} goal={goal} onClose={() => setProgress(false)} onSaved={saved}/>
      <StepSheet visible={step !== null} goalId={goal.id} step={step === 'new' ? null : step} onClose={() => setStep(null)} onSaved={saved} onDelete={removeStep}/>
      <ArrowOrderSheet visible={ordering} onClose={() => setOrdering(false)} title="Порядок шагов" items={goal.milestones} keyOf={item => item.id} labelOf={item => item.title} onCommit={ids => goalsApi.milestoneReorder(goal.id, ids).then(saved)}/>
      <LinkPickerSheet visible={linking !== null} initialKind={linking ?? 'habit'} onClose={() => setLinking(null)} linked={linked} onPick={async (kind, targetId) => {try {await goalsApi.link(goal.id, kind, targetId); toast.show('Связано'); saved();} catch (failure) {refused(failure);}}}/>
      <NoteSheet visible={noting} onClose={() => setNoting(false)} onSave={async body => {await goalsApi.noteAdd(goal.id, body); saved();}}/>
    </> : null}
    {menu.sheet}
  </View>;
}
export function GoalScreen({goalId}: {goalId: string}) {return <ServiceGate area="hub" section="Рост"><GoalBody goalId={goalId}/></ServiceGate>;}
void Icon;

const s = StyleSheet.create({
  content: {paddingBottom: 120}, why: {flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8}, whyText: {fontSize: 15, lineHeight: 22, color: palette.text},
  block: {paddingHorizontal: 16, paddingBottom: 4}, body: {fontSize: 16, lineHeight: 22, color: palette.ink, fontVariant: ['tabular-nums']}, next: {fontSize: 14, lineHeight: 20, color: palette.text, marginTop: 8},
  none: {fontSize: 14, lineHeight: 20, color: palette.muted, paddingHorizontal: 16, paddingVertical: 6},
  word: {minHeight: 44, justifyContent: 'center', paddingHorizontal: 4}, wordText: {fontSize: 14, fontWeight: '600', color: palette.accent},
  rightRow: {flexDirection: 'row', alignItems: 'center', gap: 4}, counter: {fontSize: 13, color: palette.muted, fontVariant: ['tabular-nums']},
});
