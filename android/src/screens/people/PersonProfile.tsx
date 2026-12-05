import React, {useEffect, useMemo, useRef, useState} from 'react';
import {ScrollView, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {IMPORTANCE, RELATIONSHIPS, birthdayToIso, formFromPerson, isoToBirthday, normalizePerson, paths, profileChanged, updatePerson, type PersonForm, type PersonRow} from '../../gora/people';
import {errorText} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {registerBack} from '../../gora/back';
import {ActionSheet, Button, Chip, ChipRow, Notice, ResourceView, ScreenHeader, TextField, ui, useToast} from '../../ui';
import {DateField} from '../../components/DatePicker';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {ListSkeleton} from '../../components/Skeleton';
import {draftKey, fieldsDraft, useDraft} from '../../gora/drafts';
import {formFields, formFromFields} from '../../gora/people';
import {DraftLine} from '../../components/DraftLine';
import {palette} from '../../theme';

const Label = ({text}: {text: string}) => <Text style={ui.label}>{text}</Text>;

/**
 * D04-F «Профиль»: twelve fields, so a page (not a sheet): Имя, Кто это, Важность, Телефон, Email, Должность, Компания, День рождения
 * (the shared date field, never typed as ГГГГ-ММ-ДД), Город, Теги, О человеке, Заметки. «Сохранить» in the header is a word and is active
 * only when something changed; going back with changes asks once «Сохранить изменения?». The typed form is kept as a draft (ОП-9).
 */
function ProfileBody({id}: {id: string}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), canWrite = useCanWrite('hub');
  const res = useResource<PersonRow | null>(paths.get(id), {active, topics: ['people'], cache: false});
  const person = useMemo(() => res.data ? normalizePerson(res.data) : null, [res.data]);
  const base = useMemo(() => person ? formFromPerson(person) : null, [person]);
  const [form, setForm] = useState<PersonForm | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [ask, setAsk] = useState(false), [touched, setTouched] = useState(false);
  const loaded = useRef(false);
  useEffect(() => {if (base && !loaded.current) {loaded.current = true; setForm(base);}}, [base]);
  const current = form ?? base;
  const dirty = !!current && !!base && profileChanged(current, base);
  const set = <K extends keyof PersonForm>(key: K, value: PersonForm[K]) => setForm(previous => ({...(previous ?? base!), [key]: value}));
  const draft = useDraft({key: draftKey('person', id), active: !!base, values: fieldsDraft(current ? formFields(current) : {}), baseline: fieldsDraft(base ? formFields(base) : {}),
    onRestore: saved => base && setForm(formFromFields(base, saved.fields)), onDiscard: () => base && setForm(base)});
  const valid = !!current && current.name.trim().length > 0;
  async function save() {
    setTouched(true);
    if (!person || !current || !valid || busy) return;
    setBusy(true); setError('');
    try {await updatePerson(person, current); draft.clear(); invalidate('people'); toast.show('Сохранено'); nav.pop();}
    catch (failure) {setError(errorText(failure));} finally {setBusy(false);}
  }
  const leave = () => {if (dirty && canWrite) setAsk(true); else nav.pop();};
  const leaveRef = useRef(leave); leaveRef.current = leave;
  useEffect(() => (dirty ? registerBack('segment', () => {leaveRef.current(); return true;}) : undefined), [dirty]);
  return <View style={ui.screen}>
    <ScreenHeader title="Профиль" subtitle={person?.name} back={leave} action={canWrite ? <Button title="Сохранить" size="sm" variant="ghost" disabled={!dirty || busy} loading={busy} onPress={() => void save()}/> : undefined}/>
    <ResourceView fill res={res} what="досье" section="Досье" onBack={nav.pop} skeleton={<View style={ui.content}><ListSkeleton count={6} rowHeight={56}/></View>}
      empty={{icon: 'users', title: 'Человек не найден', hint: 'Возможно, запись удалили на другом устройстве.'}} isEmpty={data => !data}>
      {() => current ? <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[ui.content, {gap: 14, paddingBottom: 48}]}>
        {draft.unsent ? <DraftLine onSend={() => void save()} onDiscard={draft.discard} busy={busy}/> : null}
        {error ? <Notice text={error} tone="error"/> : null}
        <TextField label="Имя" value={current.name} editable={canWrite} onChangeText={value => set('name', value)} autoCapitalize="words" error={touched && !valid ? 'Укажите имя' : undefined}/>
        <Label text="Кто это"/>
        <ChipRow>{RELATIONSHIPS.map(item => <Chip key={item.value} label={item.label} selected={current.relationship === item.value} onPress={canWrite ? () => set('relationship', item.value) : undefined}/>)}</ChipRow>
        <Label text="Важность"/>
        <ChipRow>{IMPORTANCE.map(item => <Chip key={item.value} label={item.label} selected={current.importance === item.value} onPress={canWrite ? () => set('importance', item.value) : undefined}/>)}</ChipRow>
        <TextField label="Телефон" value={current.phone} editable={canWrite} onChangeText={value => set('phone', value)} keyboardType="phone-pad"/>
        <TextField label="Email" value={current.email} editable={canWrite} onChangeText={value => set('email', value)} keyboardType="email-address" autoCapitalize="none" autoCorrect={false}/>
        <TextField label="Должность" value={current.title} editable={canWrite} onChangeText={value => set('title', value)}/>
        <TextField label="Компания" value={current.company} editable={canWrite} onChangeText={value => set('company', value)}/>
        <DateField label="День рождения" value={birthdayToIso(current.birthday)} placeholder="Не указан" onChange={value => canWrite && set('birthday', isoToBirthday(value))}/>
        <TextField label="Город" value={current.geography} editable={canWrite} onChangeText={value => set('geography', value)}/>
        <TextField label="Теги" value={current.tags} editable={canWrite} onChangeText={value => set('tags', value)} hint="Через запятую" autoCapitalize="none"/>
        <TextField label="О человеке" value={current.bio} editable={canWrite} onChangeText={value => set('bio', value)} multiline placeholder="Интересы, как познакомились…"/>
        <TextField label="Заметки" value={current.notes} editable={canWrite} onChangeText={value => set('notes', value)} multiline/>
      </ScrollView> : null}
    </ResourceView>
    <ActionSheet visible={ask} onClose={() => setAsk(false)} title="Сохранить изменения?" actions={[{label: 'Сохранить', icon: 'check', onPress: () => void save()}, {label: 'Не сохранять', icon: 'close', onPress: () => {draft.clear(); nav.pop();}}]}/>
  </View>;
}
export function PersonProfileScreen({id}: {id: string}) {return <ServiceGate area="hub" section="Досье"><ProfileBody id={id}/></ServiceGate>;}
void palette; void StyleSheet;
