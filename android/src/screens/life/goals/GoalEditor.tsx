import React, {useMemo, useState} from 'react';
import {Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {invalidate} from '../../../api';
import {DateField} from '../../../components/DatePicker';
import {ColorRow, EmojiRow} from '../../../components/Manage';
import {useLeaveGuard} from '../../../components/LeaveGuard';
import {errorText} from '../../../native';
import {useNav} from '../../../nav';
import {palette} from '../../../theme';
import {Button, Chip, ChipRow, Icon, Notice, ScreenHeader, TextField, ui, useToast} from '../../../ui';
import {MODE_HINT, categorySuggestions, goalsApi, parseNumber, type GoalInput, type GoalSummary, type MutationResult, type ProgressMode} from '../../../gora/goals';
import {toIso, toMs} from '../shared';

/** The words of «Как считать прогресс» (D14-E): the spec's short forms. */
export const MODE_WORDS: Record<ProgressMode, string> = {value: 'Число', manual: 'Вручную', steps: 'Шаги', habits: 'Привычки'};
const MODES: ProgressMode[] = ['value', 'manual', 'steps', 'habits'];
type Form = {title: string; description: string; emoji: string | null; category: string; color: string | null; mode: ProgressMode; target: string; current: string; unit: string; manual: string; deadline: string | null; steps: string[]};
const formOf = (goal: GoalSummary | null): Form => ({
  title: goal?.title ?? '', description: goal?.description ?? '', emoji: goal?.emoji ?? null, category: goal?.category ?? '', color: goal?.color ?? null, mode: goal?.progressMode ?? 'value',
  target: goal?.targetValue ? String(goal.targetValue) : '', current: goal ? String(goal.currentValue) : '', unit: goal?.unit ?? '', manual: goal?.manualProgress !== null && goal?.manualProgress !== undefined ? String(goal.manualProgress) : '', deadline: toIso(goal?.deadline), steps: [],
});
/** Opens the editor page of a goal («Новая цель» when `goal` is null). `onSaved` gets the server's answer. */
export function openGoalEditor(nav: {push: (element: React.ReactNode) => void}, goal: GoalSummary | null, siblings: {category: string | null}[], onSaved?: (result: MutationResult) => void) {
  nav.push(<GoalEditorPage goal={goal} siblings={siblings} onSaved={onSaved}/>);
}

/**
 * D14-E «Редактор цели» (eleven fields: a page, not a sheet): Название*, Зачем, Категория (chips of hints and an input), Метка, Эмодзи, Как считать
 * прогресс, the fields of the mode, the first steps of a new goal, Срок. «Сохранить» is a word in the header; going back with changes asks once.
 */
export function GoalEditorPage({goal, siblings = [], onSaved}: {goal: GoalSummary | null; siblings?: {category: string | null}[]; onSaved?: (result: MutationResult) => void}) {
  const nav = useNav(), toast = useToast(), base = useMemo(() => formOf(goal), [goal]);
  const [form, setForm] = useState<Form>(base), [step, setStep] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [touched, setTouched] = useState(false);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm(previous => ({...previous, [key]: value}));
  const dirty = JSON.stringify(form) !== JSON.stringify(base);
  const target = parseNumber(form.target), current = parseNumber(form.current), manual = parseNumber(form.manual);
  const invalid = (target !== null && (!Number.isFinite(target) || target <= 0)) || (current !== null && (!Number.isFinite(current) || current < 0)) || (manual !== null && (!Number.isFinite(manual) || manual < 0 || manual > 100));
  const addStep = () => {const text = step.trim(); if (!text) return; set('steps', [...form.steps, text]); setStep('');};
  async function save() {
    setTouched(true);
    if (!form.title.trim() || busy) return;
    if (invalid) {setError('Проверьте числа: цель больше нуля, прогресс от 0 до 100'); return;}
    setBusy(true); setError('');
    const patch: GoalInput = {title: form.title.trim(), description: form.description.trim() || null, emoji: form.emoji, category: form.category.trim() || null, color: form.color, progressMode: form.mode,
      ...(form.mode === 'value' ? {targetValue: target, currentValue: current ?? 0, unit: form.unit.trim() || null} : {}), manualProgress: form.mode === 'manual' ? (manual === null ? null : Math.round(manual)) : null, deadline: toMs(form.deadline)};
    try {
      const result = goal ? await goalsApi.update(goal.id, patch) : await goalsApi.create({...patch, title: form.title.trim(), ...(form.steps.length ? {milestones: form.steps} : {})});
      invalidate('goals'); toast.show(goal ? 'Сохранено' : 'Цель создана'); nav.pop(); setTimeout(() => onSaved?.(result), 0);
    } catch (failure) {setError(errorText(failure));}
    finally {setBusy(false);}
  }
  const guard = useLeaveGuard({dirty, pop: nav.pop, save: () => void save()});
  const hints = categorySuggestions(siblings).slice(0, 10);
  return <View style={ui.screen}>
    <ScreenHeader title={goal ? 'Редактировать цель' : 'Новая цель'} back={guard.leave} action={<Button title={goal ? 'Сохранить' : 'Создать'} size="sm" variant="ghost" loading={busy} disabled={!dirty && !!goal} onPress={() => void save()}/>}/>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[ui.content, {gap: 14, paddingBottom: 48}]}>
      {error ? <Notice text={error} tone="error"/> : null}
      <TextField label="Название" value={form.title} onChangeText={value => set('title', value)} placeholder="Например, прочитать 24 книги" autoFocus={!goal} maxLength={200} error={touched && !form.title.trim() ? 'Введите название цели' : undefined}/>
      <TextField label="Зачем" value={form.description} onChangeText={value => set('description', value)} placeholder="Зачем эта цель и как поймём, что она достигнута" multiline/>
      <View style={s.group}>
        <Text style={ui.label}>Категория</Text>
        <TextField value={form.category} onChangeText={value => set('category', value)} placeholder="Здоровье, Финансы…" maxLength={100}/>
        {hints.length ? <ChipRow>{hints.map(item => <Chip key={item} label={item} selected={form.category.trim().toLowerCase() === item.toLowerCase()} onPress={() => set('category', form.category.trim().toLowerCase() === item.toLowerCase() ? '' : item)}/>)}</ChipRow> : null}
      </View>
      <ColorRow value={form.color} onChange={value => set('color', value)} allowNone label="Метка"/>
      <EmojiRow value={form.emoji} onChange={value => set('emoji', value)} label="Эмодзи"/>
      <View style={s.group}>
        <Text style={ui.label}>Как считать прогресс</Text>
        <ChipRow>{MODES.map(value => <Chip key={value} label={MODE_WORDS[value]} selected={form.mode === value} onPress={() => set('mode', value)}/>)}</ChipRow>
        <Text style={ui.hint}>{MODE_HINT[form.mode]}</Text>
      </View>
      {form.mode === 'value' ? <View style={s.fields}>
        <View style={s.cell}><TextField label="Сейчас" value={form.current} onChangeText={value => set('current', value)} keyboardType="decimal-pad" placeholder="0"/></View>
        <View style={s.cell}><TextField label="Цель" value={form.target} onChangeText={value => set('target', value)} keyboardType="decimal-pad" placeholder="24"/></View>
        <View style={s.cell}><TextField label="Единица" value={form.unit} onChangeText={value => set('unit', value)} placeholder="книг" maxLength={12}/></View>
      </View> : null}
      {form.mode === 'manual' ? <TextField label="Прогресс, %" value={form.manual} onChangeText={value => set('manual', value)} keyboardType="number-pad" placeholder="0–100" maxLength={3}/> : null}
      {form.mode === 'steps' ? <View style={s.group}>
        <Text style={ui.label}>{goal ? 'Шаги' : 'Первые шаги'}</Text>
        {goal ? <Text style={ui.hint}>Шаги добавляются на странице цели.</Text> : <>
          {form.steps.map((item, index) => <View key={`${item}-${index}`} style={s.step}><Text style={s.stepText}>{item}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={`Убрать шаг: ${item}`} hitSlop={10} onPress={() => set('steps', form.steps.filter((_, at) => at !== index))} style={s.stepX}><Icon name="close" size={16} color={palette.muted}/></Pressable></View>)}
          <View style={s.addStep}><View style={ui.grow}><TextField value={step} onChangeText={setStep} placeholder="Например, выбрать первые три книги" onSubmitEditing={addStep} returnKeyType="done" maxLength={200}/></View><Button title="Добавить" variant="secondary" size="sm" disabled={!step.trim()} onPress={addStep}/></View>
        </>}
      </View> : null}
      <DateField label="Срок" value={form.deadline} onChange={value => set('deadline', value)}/>
    </ScrollView>
    {guard.sheet}
  </View>;
}
const s = StyleSheet.create({
  group: {gap: 8}, fields: {flexDirection: 'row', flexWrap: 'wrap', gap: 10}, cell: {flexGrow: 1, flexBasis: 90, minWidth: 90},
  step: {flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44}, stepText: {flex: 1, fontSize: 15, color: palette.ink}, stepX: {width: 44, height: 44, alignItems: 'center', justifyContent: 'center'},
  addStep: {flexDirection: 'row', alignItems: 'center', gap: 8},
});
