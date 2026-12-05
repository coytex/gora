import React, {useEffect, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {invalidate} from '../../api';
import {palette, space, type} from '../../theme';
import {Button, Chip, ChipRow, HairRow, Sheet, TextField, useToast} from '../../ui';
import {PHONE_TEMPLATES, PROBLEM_TEXT, WEEK_CHOICES, automationsApi, createInput, deviceTimeZone, formFromPhoneTemplate, formProblem, takesDays, takesTime, writeFailure, describeSchedule, type Automation, type PhoneTemplate, type TemplateForm} from '../../gora/automations';

/** The list of templates (step one): a glyph, a name, one line, and when it will run. */
export function TemplateList({onPick}: {onPick: (template: PhoneTemplate) => void}) {
  return <View>{PHONE_TEMPLATES.map((template, at) => <HairRow key={template.id} first={at === 0} icon={template.icon} title={template.title} line={template.schedule ? describeSchedule(template.schedule) : template.text} lines={2} lineLines={2} chevron onPress={() => onPick(template)}/>)}</View>;
}

/** The fields (step two): only what a template needs: a name, the task, the time (weekdays) or the folder. The time zone is the phone's. */
export function TemplateFields({template, form, onChange, problem, zone}: {template: PhoneTemplate; form: TemplateForm; onChange: (patch: Partial<TemplateForm>) => void; problem: keyof typeof PROBLEM_TEXT | null; zone: string}) {
  const toggle = (day: number) => onChange({days: form.days.includes(day) ? form.days.filter(item => item !== day) : [...form.days, day]});
  return <View style={s.form}>
    <TextField label="Название" value={form.name} onChangeText={name => onChange({name})} error={problem === 'name' ? PROBLEM_TEXT.name : undefined}/>
    <TextField label="Что сделать" value={form.prompt} onChangeText={prompt => onChange({prompt})} multiline error={problem === 'prompt' ? PROBLEM_TEXT.prompt : undefined} style={s.prompt}/>
    {takesDays(template) ? <View style={s.block}><Text style={s.label}>Дни</Text><ChipRow>{WEEK_CHOICES.map(choice => <Chip key={choice.day} label={choice.label} selected={form.days.includes(choice.day)} onPress={() => toggle(choice.day)}/>)}</ChipRow>{problem === 'days' ? <Text style={s.error}>{PROBLEM_TEXT.days}</Text> : null}</View> : null}
    {takesTime(template) ? <TextField label="Время" value={form.time} onChangeText={time => onChange({time})} keyboardType="numbers-and-punctuation" placeholder="9:30" hint={`По времени телефона (${zone})`} error={problem === 'time' ? PROBLEM_TEXT.time : undefined}/> : null}
    {template.folder ? <TextField label="Папка" value={form.folder} onChangeText={folder => onChange({folder})} autoCapitalize="none" autoCorrect={false} hint="Полный путь к папке на сервере" error={problem === 'folder' ? PROBLEM_TEXT.folder : undefined}/> : null}
  </View>;
}

/**
 * «Новая автоматизация»: a bottom sheet in two steps (a template, then its few fields). It always runs in the Hub on the owner's model
 * settings and tells the phone too; the project, a model of its own, a full schedule and the other triggers are for the desktop.
 */
export function TemplateSheet({visible, onClose, onCreated, initialId, initialTouched = false}: {visible: boolean; onClose: () => void; onCreated: (item: Automation | null) => void; initialId?: string; initialTouched?: boolean}) {
  const toast = useToast();
  const [template, setTemplate] = useState<PhoneTemplate | null>(null), [form, setForm] = useState<TemplateForm | null>(null), [touched, setTouched] = useState(false), [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!visible) return;
    const start = PHONE_TEMPLATES.find(item => item.id === initialId) ?? null;
    setTemplate(start); setForm(start ? formFromPhoneTemplate(start) : null); setTouched(initialTouched); setBusy(false);
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (next: PhoneTemplate) => {setTemplate(next); setForm(formFromPhoneTemplate(next)); setTouched(false);};
  const problem = template && form ? formProblem(template, form) : null;
  const create = async () => {
    setTouched(true);
    if (!template || !form || problem || busy) return;
    setBusy(true);
    const result = await automationsApi.create(createInput(template, form));
    setBusy(false);
    if (!result.ok) {toast.show(result.missing ? 'Сервер ещё не умеет это' : writeFailure(result.error), 'error'); return;}
    invalidate('automations'); toast.show('Автоматизация создана', 'success'); onCreated(result.value);
  };
  return <Sheet visible={visible} onClose={onClose} title={template ? template.title : 'Новая автоматизация'} subtitle={template ? undefined : 'Выберите, что агент будет делать сам'}
    action={template ? {label: 'Назад', onPress: () => {setTemplate(null); setForm(null);}} : undefined}
    footer={template ? <Button title="Создать" size="lg" loading={busy} onPress={() => void create()}/> : undefined}>
    {template && form ? <TemplateFields template={template} form={form} onChange={patch => setForm({...form, ...patch})} problem={touched ? problem : null} zone={deviceTimeZone()}/> : <TemplateList onPick={pick}/>}
  </Sheet>;
}
const s = StyleSheet.create({
  form: {gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.md}, prompt: {minHeight: 120, textAlignVertical: 'top'},
  block: {gap: 6}, label: {...type.subhead, color: palette.muted}, error: {...type.caption, color: palette.danger},
});
