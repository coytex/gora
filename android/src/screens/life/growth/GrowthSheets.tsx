import React, {useEffect, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {DateField} from '../../../components/DatePicker';
import {errorText} from '../../../native';
import {palette} from '../../../theme';
import {Button, Chip, ChipRow, HairRow, IconButton, SearchField, Sheet, TextField, ui, useToast} from '../../../ui';
import {formatNumber, goalsApi, parseNumber, type GoalDetail, type GoalSummary, type Milestone, type MutationResult} from '../../../gora/goals';
import {toIso, toMs} from '../shared';

/** A red line at the top of a sheet that stays open after a refusal. */
const Refusal = ({text}: {text: string}) => text ? <Text accessibilityLiveRegion="polite" style={s.error}>{text}</Text> : null;

/** D16-G «Цель для привычки»: one list of goals (a search from nine), a tap links and closes, «Отвязать» is the first row of a linked habit. */
export function GoalPickSheet({visible, goals, currentId, onClose, onPick}: {visible: boolean; goals: GoalSummary[]; currentId: string | null; onClose: () => void; onPick: (goalId: string | null) => void}) {
  const [query, setQuery] = useState('');
  useEffect(() => {if (visible) setQuery('');}, [visible]);
  const shown = goals.filter(goal => !query.trim() || goal.title.toLowerCase().includes(query.trim().toLowerCase()));
  return <Sheet visible={visible} onClose={onClose} title="Цель для привычки">
    {goals.length > 8 ? <SearchField value={query} onChangeText={setQuery} placeholder="Название цели"/> : null}
    {currentId ? <HairRow first icon="close" title="Отвязать" onPress={() => onPick(null)}/> : null}
    {shown.map((goal, index) => <HairRow key={goal.id} first={index === 0 && !currentId} icon="flag" title={goal.title} lines={2} value={goal.id === currentId ? 'сейчас' : undefined} onPress={() => onPick(goal.id)}/>)}
    {!shown.length ? <Text style={s.none}>{goals.length ? 'Ничего не нашли' : 'Целей пока нет'}</Text> : null}
  </Sheet>;
}

/**
 * D16-P «Прогресс». «Число»: the value, the arrows ‹ ›, chips «+1», «+5», «+10» that add at once. «Вручную»: a percent 0 to 100 and chips «25%»
 * to «100%». «Сохранить» sends the typed value.
 */
export function ProgressSheet({visible, goal, onClose, onSaved}: {visible: boolean; goal: GoalDetail; onClose: () => void; onSaved: (result: MutationResult) => void}) {
  const toast = useToast(), manual = goal.progressMode === 'manual';
  const [value, setValue] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {if (visible) {setValue(manual ? String(goal.manualProgress ?? 0) : String(goal.currentValue)); setError('');}}, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const number = parseNumber(value);
  const clamp = (next: number) => Math.max(0, manual ? Math.min(100, next) : next);
  const send = async (next: number, close: boolean) => {
    if (!Number.isFinite(next) || next < 0 || (manual && next > 100)) {setError(manual ? 'Процент от 0 до 100' : 'Введите число не меньше нуля'); return;}
    setBusy(true); setError('');
    try {onSaved(await goalsApi.update(goal.id, manual ? {manualProgress: Math.round(next)} : {currentValue: next})); setValue(String(next)); if (close) onClose();}
    catch (failure) {setError(errorText(failure));}
    finally {setBusy(false);}
  };
  const step = (delta: number) => setValue(String(clamp((number ?? 0) + delta)));
  const adds = goal.targetValue ? [1, 5, 10].filter(item => item <= goal.targetValue!) : [1, 5, 10];
  return <Sheet visible={visible} onClose={onClose} title="Прогресс" subtitle={manual ? 'Сколько процентов уже сделано' : goal.targetValue ? `Цель: ${formatNumber(goal.targetValue)}${goal.unit ? ` ${goal.unit}` : ''}` : goal.title} footer={<Button title="Сохранить" loading={busy} onPress={() => void send(number ?? NaN, true)}/>}>
    <Refusal text={error}/>
    <View style={ui.row}>
      <IconButton name="chevron-left" label="Меньше" variant="surface" onPress={() => step(manual ? -5 : -1)}/>
      <View style={ui.grow}><TextField value={value} onChangeText={setValue} keyboardType="decimal-pad" autoFocus label={manual ? 'Процент' : goal.unit ? `Сейчас, ${goal.unit}` : 'Текущее значение'}/></View>
      <IconButton name="chevron-right" label="Больше" variant="surface" onPress={() => step(manual ? 5 : 1)}/>
    </View>
    <ChipRow>{manual ? [25, 50, 75, 100].map(item => <Chip key={item} label={`${item}%`} selected={number === item} onPress={() => setValue(String(item))}/>) : adds.map(item => <Chip key={item} label={`+${item}`} onPress={() => void send(clamp((number ?? 0) + item), false)}/>)}</ChipRow>
  </Sheet>;
}

/** D16-S «Шаг»: «Что сделать»*, «Срок». «Добавить» / «Сохранить», in an edit «Удалить» as a ghost word. */
export function StepSheet({visible, goalId, step, onClose, onSaved, onDelete}: {visible: boolean; goalId: string; step: Milestone | null; onClose: () => void; onSaved: (result: MutationResult) => void; onDelete?: (step: Milestone) => void}) {
  const [title, setTitle] = useState(''), [due, setDue] = useState<string | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [touched, setTouched] = useState(false);
  useEffect(() => {if (visible) {setTitle(step?.title ?? ''); setDue(toIso(step?.dueDate)); setError(''); setTouched(false);}}, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  async function save() {
    setTouched(true);
    if (!title.trim() || busy) return;
    setBusy(true); setError('');
    try {onSaved(step ? await goalsApi.milestoneUpdate(step.id, {title: title.trim(), dueDate: toMs(due)}) : await goalsApi.milestoneAdd(goalId, title.trim(), toMs(due))); onClose();}
    catch (failure) {setError(errorText(failure));}
    finally {setBusy(false);}
  }
  return <Sheet visible={visible} onClose={onClose} title={step ? 'Шаг' : 'Новый шаг'} footer={<>
    <Button title={step ? 'Сохранить' : 'Добавить'} loading={busy} onPress={() => void save()}/>
    {step && onDelete ? <Button title="Удалить" variant="ghost" onPress={() => {onClose(); onDelete(step);}}/> : null}
  </>}>
    <Refusal text={error}/>
    <TextField label="Что сделать" value={title} onChangeText={setTitle} autoFocus={!step} maxLength={200} placeholder="Например, выбрать первые три книги" error={touched && !title.trim() ? 'Напишите, что сделать' : undefined}/>
    <DateField label="Срок" value={due} onChange={setDue}/>
  </Sheet>;
}

/** D16-N «Заметка»: one field, «Записать». */
export function NoteSheet({visible, onClose, onSave}: {visible: boolean; onClose: () => void; onSave: (body: string) => Promise<void>}) {
  const [body, setBody] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {if (visible) {setBody(''); setError('');}}, [visible]);
  async function save() {
    if (!body.trim() || busy) return;
    setBusy(true); setError('');
    try {await onSave(body.trim()); onClose();}
    catch (failure) {setError(errorText(failure));}
    finally {setBusy(false);}
  }
  return <Sheet visible={visible} onClose={onClose} title="Заметка" footer={<Button title="Записать" loading={busy} disabled={!body.trim()} onPress={() => void save()}/>}>
    <Refusal text={error}/>
    <TextField value={body} onChangeText={setBody} multiline autoFocus placeholder="Что получается, что мешает, что понял"/>
  </Sheet>;
}
const s = StyleSheet.create({error: {fontSize: 14, color: palette.danger}, none: {fontSize: 14, color: palette.muted, paddingVertical: 12}});
