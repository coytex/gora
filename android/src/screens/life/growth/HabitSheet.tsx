import React, {useEffect, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {ColorRow} from '../../../components/Manage';
import {errorText} from '../../../native';
import {palette} from '../../../theme';
import {Button, Chip, ChipRow, Segmented, Sheet, TextField, ui} from '../../../ui';
import {EVERY_DAY, WEEKDAY_CHIPS, normalizeTime, scheduleLabel, toggleWeekday, type Habit, type HabitDraft} from '../../../gora/habits';
import {goalDaysError} from '../../../gora/growth-ui';

/** D16-H reminder chips: the four hours of the spec, «Без напоминания» and «Своё время…» (a field, «ЧЧ:ММ»). */
export const REMINDER_TIMES = ['08:00', '12:00', '18:00', '21:00'];
const emptyDraft = (type: 'good' | 'bad'): HabitDraft => ({name: '', type, color: null, schedule: EVERY_DAY, reminderTime: null, goalDays: null});

/**
 * D16-H «Привычка» (a form sheet, six fields): Название, Тип («Развиваю» / «Бросаю»), Цвет, then for a good habit Дни and Напоминание, for a
 * quitting one the goal in days without a relapse. The button is a word: «Добавить привычку» / «Сохранить». A server refusal is a red line
 * at the top and the sheet stays open.
 */
export function HabitSheet({visible, habit, defaultType, onClose, onSave}: {visible: boolean; habit: Habit | null; defaultType: 'good' | 'bad'; onClose: () => void; onSave: (draft: HabitDraft, habit: Habit | null) => Promise<void>}) {
  const [draft, setDraft] = useState<HabitDraft>(() => emptyDraft(defaultType)), [time, setTime] = useState(''), [own, setOwn] = useState(false), [goal, setGoal] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!visible) return;
    const next = habit ? {name: habit.name, type: habit.type, color: habit.color, schedule: habit.schedule, reminderTime: habit.reminderTime, goalDays: habit.goalDays} : emptyDraft(defaultType);
    setDraft(next); setTime(next.reminderTime ?? ''); setOwn(!!next.reminderTime && !REMINDER_TIMES.includes(next.reminderTime)); setGoal(next.goalDays ? String(next.goalDays) : ''); setBusy(false); setError(''); setTouched(false);
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = <K extends keyof HabitDraft>(key: K, value: HabitDraft[K]) => setDraft(previous => ({...previous, [key]: value}));
  const timeBad = !!time.trim() && normalizeTime(time) === null, goalProblem = goalDaysError(goal), goalBad = goalProblem !== null;
  const nameBad = touched && !draft.name.trim();
  async function save() {
    setTouched(true);
    if (!draft.name.trim() || timeBad || goalBad || busy) return;
    setBusy(true); setError('');
    try {await onSave({...draft, name: draft.name.trim(), reminderTime: draft.type === 'good' && time.trim() ? normalizeTime(time) : null, goalDays: draft.type === 'bad' && goal.trim() ? Number(goal.trim()) : null}, habit); onClose();}
    catch (failure) {setError(errorText(failure));}
    finally {setBusy(false);}
  }
  const preset = REMINDER_TIMES.includes(normalizeTime(time) ?? '') && !own ? normalizeTime(time) : null;
  return <Sheet visible={visible} onClose={onClose} title={habit ? 'Привычка' : 'Новая привычка'} subtitle={habit ? habit.name : draft.type === 'good' ? 'Что хотите делать регулярно' : 'От чего хотите отказаться'}
    footer={<Button title={habit ? 'Сохранить' : 'Добавить привычку'} loading={busy} onPress={() => void save()}/>}>
    {error ? <Text accessibilityLiveRegion="polite" style={s.error}>{error}</Text> : null}
    <TextField label="Название" value={draft.name} onChangeText={value => {set('name', value); if (error) setError('');}} placeholder={draft.type === 'good' ? 'Например, зарядка' : 'Например, сладкое после 18:00'} autoFocus={!habit} maxLength={200} returnKeyType="done" error={nameBad ? 'Напишите название' : undefined}/>
    <View style={s.group}>
      <Text style={ui.label}>Тип</Text>
      <Segmented value={draft.type} onChange={value => set('type', value)} options={[{value: 'good', label: 'Развиваю'}, {value: 'bad', label: 'Бросаю'}]}/>
    </View>
    <ColorRow value={draft.color} onChange={value => set('color', value)} allowNone label="Цвет"/>
    {draft.type === 'good' ? <>
      <View style={s.group}>
        <Text style={ui.label}>Дни</Text>
        <ChipRow>
          <Chip label="Каждый день" selected={draft.schedule.length === 7} onPress={() => set('schedule', EVERY_DAY)}/>
          {WEEKDAY_CHIPS.map(chip => <Chip key={chip.value} label={chip.label} selected={draft.schedule.length < 7 && draft.schedule.includes(chip.value)} onPress={() => set('schedule', toggleWeekday(draft.schedule.length === 7 ? [chip.value] : draft.schedule, chip.value))}/>)}
        </ChipRow>
        <Text style={s.hint}>{scheduleLabel(draft.schedule)}</Text>
      </View>
      <View style={s.group}>
        <Text style={ui.label}>Напоминание</Text>
        <ChipRow>
          <Chip label="Без напоминания" selected={!time.trim()} onPress={() => {setTime(''); setOwn(false);}}/>
          {REMINDER_TIMES.map(item => <Chip key={item} label={item} selected={preset === item} onPress={() => {setTime(item); setOwn(false);}}/>)}
          <Chip label="Своё время…" selected={own} onPress={() => setOwn(true)}/>
        </ChipRow>
        {own ? <TextField value={time} onChangeText={setTime} placeholder="ЧЧ:ММ" keyboardType="numbers-and-punctuation" autoCorrect={false} maxLength={5} autoFocus error={timeBad ? 'Время в формате ЧЧ:ММ, например 07:30' : undefined}/> : null}
      </View>
    </> : <TextField label="Цель, дней без срывов" value={goal} onChangeText={setGoal} placeholder="Например, 90" keyboardType="number-pad" maxLength={5} error={goalProblem ?? undefined}/>}
  </Sheet>;
}
const s = StyleSheet.create({group: {gap: 8}, hint: {fontSize: 13, color: palette.muted}, error: {fontSize: 14, color: palette.danger}});
