import React, {useMemo, useState} from 'react';
import {Animated, PixelRatio, Pressable, RefreshControl, ScrollView, StyleSheet, Text, useWindowDimensions, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {CheckCircle} from '../../components/CheckCircle';
import {DraftLine} from '../../components/DraftLine';
import {useMenu, useUndo} from '../../components/Manage';
import {SectionLabel} from '../../components/Rows';
import {ListSkeleton} from '../../components/Skeleton';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {delayAfterSheet} from '../../components/Sheet';
import {ROLE_WRITE_DENIED} from '../../components/NoAccess';
import {OFFLINE_CODES} from '../../gora/contracts';
import {draftKey, fieldsDraft, useDraft} from '../../gora/drafts';
import {plural, relative, shortDate} from '../../format';
import {amount, usePress} from '../../motion';
import {errorCode, errorText} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {ActionSheet, Button, HairRow, Icon, IconButton, ProgressBar, Roll, ScreenHeader, StateView, TextField, ui, useToast} from '../../ui';
import {isFinished} from '../../gora/goals';
import {growthApi, normalizeGrowth, type Growth} from '../../gora/growth';
import {QUIT_STAGES, bestStreak, dayWords, gridColumns, monthCells, quitLine, quitProgress, scheduleSentence, type MonthCell} from '../../gora/growth-ui';
import {cleanLabel, habitsApi, scheduleLabel, toBadHabit, toGoodHabit, ymd, type BadHabit, type BadHabitWire, type GoodHabit, type GoodStatus, type Habit, type HabitComment, type HabitDraft, type HabitLog, type Relapse} from '../../gora/habits';
import {toMs} from './shared';
import {HabitSheet} from './growth/HabitSheet';
import {GoalPickSheet} from './growth/GrowthSheets';
import {GoalScreen} from './GoalScreen';

/** One cell of the 30-day grid: ink = marked, an outline = a skipped scheduled day, a dot = not on the schedule; a tap opens the day sheet. */
function Cell({cell, size, today, onPress}: {cell: MonthCell; size: number; today: boolean; onPress: () => void}) {
  const press = usePress(amount.tapScale);
  return <Pressable accessibilityRole="button" accessibilityLabel={cell.label} onPress={onPress} onPressIn={press.onPressIn} onPressOut={press.onPressOut} style={{width: size, height: size + 6, alignItems: 'center', justifyContent: 'center'}}>
    <Animated.View style={[s.cell, {width: size - 8, height: size - 8, transform: [{scale: press.scale}]}, cell.state === 'done' && s.cellOn, cell.state === 'missed' && s.cellMissed, cell.state === 'open' && s.cellOpen, today && s.cellToday]}>
      {cell.state === 'off' ? <View style={s.offDot}/> : <Text style={[s.cellText, cell.state === 'done' && {color: palette.bg}]}>{cell.day}</Text>}
    </Animated.View>
  </Pressable>;
}

/**
 * D15 «Привычка»: a good habit shows «Сегодня» (a big word button «Отметить сегодня» that becomes «Отмечено»), the streak, the last 30 days as a grid
 * (a tap on a day marks or unmarks it), the schedule and the comments. A habit being quit shows days without a relapse and the line to the goal,
 * «Записать срыв», the stages 7, 30, 60, 90 and the list of relapses. Nothing red, no flame; every deletion is deferred with «Отменить».
 */
function HabitBody({habitId}: {habitId: string}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), undo = useUndo(), menu = useMenu(), canWrite = useCanWrite('hub');
  const today = ymd(new Date()), {width} = useWindowDimensions(), narrow = PixelRatio.getFontScale() >= 1.3 || width <= 340;
  const good = useResource<GoodStatus>(habitsApi.goodPath(7), {active, topics: ['habits'], cache: false});
  const bad = useResource<BadHabitWire[]>(habitsApi.badPath(), {active, topics: ['habits'], cache: false});
  const logs = useResource<HabitLog[]>(habitsApi.logsPath(habitId, today), {active, topics: ['habits'], cache: false});
  const relapses = useResource<Relapse[]>(habitsApi.relapsesPath(habitId), {active, topics: ['habits'], cache: false});
  const comments = useResource<HabitComment[]>(habitsApi.commentsPath(habitId), {active, topics: ['habits'], cache: false});
  const growth = useResource<Growth>(growthApi.path(today), {active, topics: ['goals', 'habits'], cache: false});
  const [hidden, setHidden] = useState<string[]>([]), [day, setDay] = useState<MonthCell | null>(null), [editing, setEditing] = useState(false), [linking, setLinking] = useState(false), [readOnly, setReadOnly] = useState(false), [text, setText] = useState(''), [busy, setBusy] = useState(false);
  const writable = canWrite && !readOnly;

  const goodHabit: GoodHabit | null = useMemo(() => {const wire = good.data?.habits.find(item => item.id === habitId); return wire ? toGoodHabit(wire, today) : null;}, [good.data, habitId, today]);
  const badHabit: BadHabit | null = useMemo(() => {const wire = bad.data?.find(item => item.id === habitId); return wire ? toBadHabit(wire) : null;}, [bad.data, habitId]);
  const habit: Habit | null = goodHabit ?? badHabit;
  const goalOf = useMemo(() => normalizeGrowth(growth.data)?.goals.find(goal => goal.habits.some(item => item.id === habitId)) ?? null, [growth.data, habitId]);
  const marked = useMemo(() => new Set((logs.data || []).map(log => String(log.date).slice(0, 10))), [logs.data]);
  const cells = useMemo(() => goodHabit ? monthCells(marked, goodHabit.schedule, today) : [], [marked, goodHabit, today]);
  const commentRows = (comments.data || []).filter(item => !hidden.includes(item.id)), relapseRows = (relapses.data || []).filter(item => !hidden.includes(item.id));
  const refresh = () => {invalidate('habits'); invalidate('goals');};
  const refused = (failure: unknown) => {
    if (/FORBIDDEN/.test(String((failure as {code?: string})?.code ?? ''))) {setReadOnly(true); toast.show(ROLE_WRITE_DENIED, 'error');}
    else if (OFFLINE_CODES.includes(errorCode(failure))) toast.show('Нет связи. Не сохранено', 'error'); else toast.show(errorText(failure), 'error');
  };
  const later = (action: () => void) => setTimeout(action, delayAfterSheet() + 20);
  const hide = (id: string) => setHidden(list => [...list, id]), unhide = (id: string) => setHidden(list => list.filter(item => item !== id));
  const draft = useDraft({key: draftKey('habit-comment', habitId), active: !!habit, values: fieldsDraft({body: text}), baseline: fieldsDraft({body: ''}), onRestore: saved => setText(saved.fields.body ?? ''), onDiscard: () => setText('')});

  const markToday = async () => {
    if (!goodHabit) return;
    const wasDone = goodHabit.completedToday;
    try {await habitsApi.logToggle(habitId, today); refresh(); if (wasDone) undo.changed('Снято', () => habitsApi.logToggle(habitId, today), refresh);}
    catch (failure) {refused(failure);}
  };
  const setDayMark = async (cell: MonthCell, on: boolean) => {
    try {await (on ? habitsApi.logDay(habitId, cell.date) : habitsApi.unlogDay(habitId, cell.date)); refresh();}
    catch (failure) {refused(failure);}
  };
  const relapse = () => {habitsApi.relapseAdd(habitId).then(created => {refresh(); undo.changed('Срыв записан', () => habitsApi.relapseDelete(created.id), refresh);}).catch(refused);};
  const removeRelapse = (item: Relapse) => {hide(item.id); undo.deferred('срыв', () => habitsApi.relapseDelete(item.id), () => unhide(item.id), () => {unhide(item.id); refresh();});};
  const removeComment = (item: HabitComment) => {hide(item.id); undo.deferred('заметка', () => habitsApi.commentDelete(item.id), () => unhide(item.id), () => {unhide(item.id); void comments.reload();});};
  const addComment = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {await habitsApi.commentAdd(habitId, text.trim()); draft.clear(); setText(''); void comments.reload(); toast.show('Заметка добавлена');}
    catch (failure) {refused(failure);}
    finally {setBusy(false);}
  };
  const pause = (paused: boolean) => habitsApi.setPaused(habitId, paused).then(() => {refresh(); undo.changed(paused ? 'Привычка на паузе' : 'Привычка возобновлена', () => habitsApi.setPaused(habitId, !paused), refresh);}).catch(refused);
  const archive = (to: boolean) => habitsApi.archive(habitId, to).then(() => {refresh(); undo.changed(to ? 'Привычка в архиве' : 'Привычка возвращена', () => habitsApi.archive(habitId, !to), refresh);}).catch(refused);
  const removeHabit = () => {
    if (!habit) return;
    const victim = habit; nav.pop();
    undo.deferred(`привычка «${victim.name}»`, () => habitsApi.remove(victim.id), () => refresh(), () => refresh());
  };
  const link = (goalId: string | null) => {
    const from = goalOf?.id ?? null;
    if (from === goalId) return;
    growthApi.linkHabit(habitId, goalId).then(() => {refresh(); undo.changed(goalId ? 'Привязано к цели' : 'Привычка отвязана', () => growthApi.linkHabit(habitId, from), refresh);}).catch(refused);
  };
  const save = async (draftValues: HabitDraft, current: Habit | null) => {if (current) await habitsApi.update(current.id, draftValues); toast.show('Сохранено'); refresh();};
  const openMenu = () => habit && menu.open(habit.name, [
    {label: 'Редактировать', icon: 'edit', onPress: () => later(() => setEditing(true))},
    habit.state === 'archived' ? null : habit.state === 'paused' ? {label: 'Возобновить', icon: 'play', onPress: () => void pause(false)} : {label: 'Пауза', icon: 'pause', onPress: () => void pause(true)},
    badHabit ? null : goalOf ? {label: 'Отвязать', icon: 'close', onPress: () => link(null)} : {label: 'Привязать к цели…', icon: 'flag', onPress: () => later(() => setLinking(true))},
    habit.state === 'archived' ? {label: 'Вернуть из архива', icon: 'undo', onPress: () => void archive(false)} : {label: 'В архив', icon: 'archive', onPress: () => void archive(true)},
    {label: 'Удалить', icon: 'trash', danger: true, onPress: removeHabit},
  ]);

  const loading = (good.loading && !good.data) || (bad.loading && !bad.data), notFound = !loading && !habit;
  const failed = notFound && !!(good.error && !good.data) && !!(bad.error && !bad.data);
  const columns = gridColumns(narrow), size = Math.floor(Math.min(56, (width - 24) / columns));
  const stateWord = habit?.state === 'paused' ? 'На паузе' : habit?.state === 'archived' ? 'В архиве' : null;
  const streak = goodHabit?.streak ?? 0, best = Math.max(bestStreak(marked, today), streak);
  const schedule = goodHabit ? scheduleSentence({days: scheduleLabel(goodHabit.schedule).replace(/,/g, ''), reminder: goodHabit.reminderTime, goal: goalOf?.title}) : '';

  const body = () => {
    if (!habit) return null;
    return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={good.refreshing} onRefresh={() => {void good.reload(); void bad.reload(); void logs.reload(); void relapses.reload(); void comments.reload();}} colors={[palette.accent]} tintColor={palette.accent}/>}>
      <SectionLabel title="Сегодня"/>
      {goodHabit ? <View style={s.today}>
        {stateWord ? <View style={s.stateRow}><Text style={s.stateWord}>{stateWord}</Text>{writable ? <Button title={goodHabit.state === 'archived' ? 'Вернуть из архива' : 'Возобновить'} variant="secondary" size="sm" onPress={() => goodHabit.state === 'archived' ? void archive(false) : void pause(false)}/> : null}</View>
          : <Pressable accessibilityRole="button" accessibilityState={{checked: goodHabit.completedToday, disabled: !writable}} accessibilityLabel={goodHabit.completedToday ? 'Отмечено. Снять отметку' : 'Отметить сегодня'} disabled={!writable} onPress={() => void markToday()} style={[s.bigButton, goodHabit.completedToday && s.bigButtonOn, !writable && {opacity: .5}]}>
            {goodHabit.completedToday ? <Icon name="check" size={20} color={palette.bg} strokeWidth={2.4}/> : null}
            <Text style={[s.bigText, goodHabit.completedToday && {color: palette.bg}]}>{goodHabit.completedToday ? 'Отмечено' : 'Отметить сегодня'}</Text>
          </Pressable>}
        <View style={s.streakRow}><Icon name="zap" size={16} color={palette.muted}/><Text style={s.streakText}>{streak > 0 ? <>Серия <Roll value={streak} style={s.streakText}/> {plural(streak, 'день', 'дня', 'дней')}</> : 'Серия не начата'}{best > 0 ? ` · лучшая ${best}` : ''}</Text></View>
      </View> : badHabit ? <View style={s.today}>
        <Text style={s.quitLine}>{quitLine(badHabit)}</Text>
        {quitProgress(badHabit) !== null ? <View style={{marginTop: 8}}><ProgressBar value={quitProgress(badHabit)!} color={palette.ink} height={4}/></View> : null}
        {stateWord ? <View style={s.stateRow}><Text style={s.stateWord}>{stateWord}</Text>{writable ? <Button title={badHabit.state === 'archived' ? 'Вернуть из архива' : 'Возобновить'} variant="secondary" size="sm" onPress={() => badHabit.state === 'archived' ? void archive(false) : void pause(false)}/> : null}</View>
          : writable ? <View style={{marginTop: 12}}><Button title="Записать срыв" variant="secondary" onPress={relapse}/></View> : null}
      </View> : null}

      {goodHabit ? <>
        <SectionLabel title="Последние 30 дней"/>
        <View style={s.grid} accessibilityLabel="Последние 30 дней">{Array.from({length: Math.ceil(cells.length / columns)}, (_, row) => <View key={row} style={s.gridRow}>{cells.slice(row * columns, row * columns + columns).map(cell => <Cell key={cell.date} cell={cell} size={size} today={cell.date === today} onPress={() => writable ? setDay(cell) : undefined}/>)}</View>)}</View>
        <HairRow first icon="calendar" title={schedule} lines={3} onPress={goalOf ? () => nav.push(<GoalScreen goalId={goalOf.id}/>) : undefined} chevron={!!goalOf} label={schedule}/>
      </> : null}

      {badHabit ? <>
        <SectionLabel title="Этапы"/>
        {QUIT_STAGES.map((days, index) => <HairRow key={days} first={index === 0} icon={badHabit.cleanDays >= days ? 'check' : 'clock'} title={`${days} ${plural(days, 'день', 'дня', 'дней')}`} value={badHabit.cleanDays >= days ? 'пройден' : undefined}/>)}
        <SectionLabel title="Срывы" count={relapseRows.length || undefined}/>
        {relapses.error && !relapses.data ? <HairRow first title="Не удалось загрузить срывы" trailing={<Text style={s.link}>Повторить</Text>} onPress={() => void relapses.reload()}/>
          : relapseRows.length ? relapseRows.map((item, index) => <HairRow key={item.id} first={index === 0} icon="alert" title={shortDate(toMs(item.happenedAt))} line={item.note || undefined} lines={2} lineLines={3}
              actions={writable ? [{name: 'delete', label: 'Удалить'}] : undefined} onAction={() => removeRelapse(item)} onLongPress={writable ? () => menu.open(shortDate(toMs(item.happenedAt)), [{label: 'Удалить', icon: 'trash', danger: true, onPress: () => removeRelapse(item)}]) : undefined}/>)
          : <Text style={s.none}>Срывов не было.</Text>}
      </> : null}

      <SectionLabel title="Комментарии" count={commentRows.length || undefined}/>
      {writable ? <View style={s.composer}>
        {draft.unsent ? <DraftLine onSend={() => void addComment()} onDiscard={draft.discard} busy={busy}/> : null}
        <TextField value={text} onChangeText={setText} placeholder="Заметка о привычке" multiline maxLength={2000}/>
        <Button title="Добавить" variant="secondary" loading={busy} disabled={!text.trim()} onPress={() => void addComment()}/>
      </View> : null}
      {comments.error && !comments.data ? <HairRow first title="Не удалось загрузить комментарии" trailing={<Text style={s.link}>Повторить</Text>} onPress={() => void comments.reload()}/>
        : commentRows.length ? commentRows.map((item, index) => <HairRow key={item.id} first={index === 0} icon="notebook-pen" title={item.body} lines={6} line={relative(toMs(item.createdAt))}
            actions={writable ? [{name: 'delete', label: 'Удалить'}] : undefined} onAction={() => removeComment(item)} onLongPress={writable ? () => menu.open(undefined, [{label: 'Удалить', icon: 'trash', danger: true, onPress: () => removeComment(item)}]) : undefined}/>)
        : !writable ? <Text style={s.none}>Заметок пока нет.</Text> : null}
    </ScrollView>;
  };
  return <View style={ui.screen}>
    <ScreenHeader title={habit?.name ?? 'Привычка'} subtitle={habit ? [badHabit ? 'Бросаю' : 'Развиваю', stateWord?.toLowerCase()].filter(Boolean).join(' · ') : undefined} back={nav.pop} action={habit && writable ? <IconButton name="more" label="Действия с привычкой" onPress={openMenu}/> : undefined}/>
    {loading ? <View style={ui.content}><ListSkeleton count={5} rowHeight={72}/></View>
      : failed ? <StateView icon="alert" title="Привычка недоступна" detail={good.error || bad.error} action={<Button title="Повторить" variant="secondary" onPress={() => {void good.reload(); void bad.reload();}}/>}/>
      : notFound ? <StateView icon="repeat" title="Привычка не найдена" detail="Возможно, её удалили на другом устройстве." action={<Button title="Назад" variant="secondary" onPress={nav.pop}/>}/>
      : body()}
    <ActionSheet visible={day !== null} onClose={() => setDay(null)} title={day ? dayWords(day.date) : undefined} subtitle="День" actions={day ? [day.state === 'done'
      ? {label: 'Снять', icon: 'close', onPress: () => void setDayMark(day, false)} : {label: 'Отметить', icon: 'check', onPress: () => void setDayMark(day, true)}] : []}/>
    <HabitSheet visible={editing} habit={habit} defaultType={badHabit ? 'bad' : 'good'} onClose={() => setEditing(false)} onSave={save}/>
    <GoalPickSheet visible={linking} goals={(normalizeGrowth(growth.data)?.goals ?? []).filter(goal => !isFinished(goal))} currentId={goalOf?.id ?? null} onClose={() => setLinking(false)} onPick={goalId => {setLinking(false); link(goalId);}}/>
    {menu.sheet}
  </View>;
}
export function HabitScreen({habitId}: {habitId: string}) {return <ServiceGate area="hub" section="Рост"><HabitBody habitId={habitId}/></ServiceGate>;}
void cleanLabel;

const s = StyleSheet.create({
  content: {paddingBottom: 120}, today: {paddingHorizontal: 16, paddingBottom: 8},
  bigButton: {minHeight: 56, borderRadius: 16, borderWidth: 1.5, borderColor: palette.ink, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 16},
  bigButtonOn: {backgroundColor: palette.ink}, bigText: {fontSize: 17, fontWeight: '600', color: palette.ink},
  streakRow: {flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 12}, streakText: {fontSize: 15, color: palette.text, fontVariant: ['tabular-nums']},
  stateRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', minHeight: 48}, stateWord: {fontSize: 16, fontWeight: '600', color: palette.ink},
  quitLine: {fontSize: 18, fontWeight: '600', color: palette.ink, fontVariant: ['tabular-nums']},
  grid: {paddingHorizontal: 12, paddingBottom: 6}, gridRow: {flexDirection: 'row'},
  cell: {borderRadius: 8, alignItems: 'center', justifyContent: 'center'}, cellOn: {backgroundColor: palette.ink}, cellMissed: {borderWidth: 1.5, borderColor: palette.lineStrong}, cellOpen: {borderWidth: 1.5, borderColor: palette.ink, borderStyle: 'dashed'},
  cellToday: {borderWidth: 2, borderColor: palette.accent}, cellText: {fontSize: 12, color: palette.muted, fontVariant: ['tabular-nums']}, offDot: {width: 4, height: 4, borderRadius: 2, backgroundColor: palette.subtle},
  none: {fontSize: 14, color: palette.muted, paddingHorizontal: 16, paddingVertical: 8}, link: {fontSize: 13, fontWeight: '600', color: palette.accent},
  composer: {paddingHorizontal: 16, gap: 8, paddingBottom: 8},
});
