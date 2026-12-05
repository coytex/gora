import React, {useCallback, useMemo, useState} from 'react';
import {RefreshControl, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {call, rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {EnterRow} from '../../motion';
import {palette} from '../../theme';
import {Button, ErrorState, Icon, LockedNote, NoAccess, OfflineState, ScreenHeader, Sheet, ui, useToast} from '../../ui';
import {HairRow, SectionLabel} from '../../components/Rows';
import {ListSkeleton} from '../../components/Skeleton';
import {recheckAccess, useDeviceAccess} from '../../gora/device-access';
import {OFFLINE_CODES} from '../../gora/contracts/errors';
import {passportRows, passportValueLine, type PassportRow} from '../../gora/project-hub';
import {WAITING_TOPIC} from '../../gora/waiting';
import {writeFailureText} from '../../gora/write-error';
import type {PassportQuestion, PassportView, ResultFeed} from '../../gora/contracts';

export const STUB_NOTE = (need: Pick<PassportQuestion, 'what' | 'placeholder'>) => `Агент напишет [${(need.placeholder || need.what).trim()}]`;

/** One question of an agent: what is missing, where it stands, a field and two words — «Ответить» or «Подставить заглушку» (with what the agent will write). */
function NeedRow({need, canWrite, onDone}: {need: PassportQuestion; canWrite: boolean; onDone: () => void}) {
  const toast = useToast(), [value, setValue] = useState(''), [busy, setBusy] = useState<'answer' | 'stub' | null>(null), [done, setDone] = useState(false);
  const run = async (kind: 'answer' | 'stub') => {
    setBusy(kind);
    try {
      const result = kind === 'answer' ? await call<{ok?: boolean}>('passport.answerNeed', {needId: need.id, value: value.trim()}, true) : await call<{ok?: boolean}>('passport.stubNeed', {needId: need.id}, true);
      if (result && result.ok === false) {toast.show('Не получилось. Попробуйте ещё раз', 'error'); return;}
      setDone(true); toast.show(kind === 'answer' ? 'Ответ отправлен агенту' : 'Агент подставит заглушку', 'success'); invalidate(WAITING_TOPIC); setTimeout(onDone, 600);
    } catch (failure) {toast.show(writeFailureText(failure), 'error');}
    finally {setBusy(null);}
  };
  return <View style={s.need} accessibilityLabel={`Вопрос агента: ${need.what}`}>
    <View style={s.needHead}><Text style={s.needTitle}>{need.what}</Text>{done ? <Icon name="check" size={20} color={palette.success}/> : null}</View>
    {need.where ? <Text style={s.muted}>{need.where}</Text> : null}
    {!done ? <>
      <TextInput accessibilityLabel="Ваш ответ" value={value} onChangeText={setValue} editable={canWrite} placeholder="Ваш ответ" placeholderTextColor={palette.subtle} selectionColor={palette.accent} style={[ui.input, s.input]} maxLength={500}/>
      <View style={s.buttons}>
        <Button title="Ответить" size="sm" disabled={!canWrite || !value.trim() || !!busy} loading={busy === 'answer'} onPress={() => void run('answer')}/>
        <Button title="Подставить заглушку" size="sm" variant="secondary" disabled={!canWrite || !!busy} loading={busy === 'stub'} onPress={() => void run('stub')}/>
      </View>
      <Text style={s.muted}>{STUB_NOTE(need)}</Text>
    </> : null}
  </View>;
}

/**
 * B25 «Паспорт проекта»: the questions agents ask (answer or leave a stand-in) and the facts the project knows. The fields, their names and
 * their order are what the server sends; the phone has no field of its own, so nothing about a business is written here. A fact opens
 * a sheet with a multi-line field and «Сохранить». A phone that only reads sees the values and a locked line.
 */
export function PassportScreen({projectId, name}: {projectId: string; name: string}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), access = useDeviceAccess(), canWrite = access.canWrite('projects');
  const passport = useResource<PassportView>(rpcPath('passport.get', {projectId}), {active, topics: ['projects'], cache: false});
  const feed = useResource<ResultFeed>(rpcPath('results.list', {projectId}), {active, topics: [WAITING_TOPIC], cache: false});
  const rows = useMemo(() => passportRows(passport.data), [passport.data]);
  const [editing, setEditing] = useState<PassportRow | null>(null), [draft, setDraft] = useState(''), [saving, setSaving] = useState(false), [problem, setProblem] = useState('');
  const questions = feed.data?.questions ?? [];
  const [gone, setGone] = useState<string[]>([]);
  const reload = useCallback(() => {void passport.reload(); void feed.reload();}, [passport, feed]);
  const open = (row: PassportRow) => {setEditing(row); setDraft(row.value); setProblem('');};
  const save = async () => {
    if (!editing) return;
    setSaving(true); setProblem('');
    try {
      const fields: Record<string, string> = {};
      for (const row of rows) fields[row.key] = row.key === editing.key ? draft : row.value;
      await call('passport.save', {projectId, fields}, true);
      setEditing(null); toast.show('Сохранено', 'success'); await passport.reload();
    } catch (failure) {setProblem(writeFailureText(failure));}
    finally {setSaving(false);}
  };
  const body = () => {
    if (passport.forbidden) return <NoAccess info={passport.forbidden} section="Паспорт проекта" onBack={nav.pop} onRecheck={async () => {await recheckAccess(); reload();}}/>;
    if (!passport.data) {
      if (passport.loading && !passport.error) return <View style={s.pad}><ListSkeleton count={5} rowHeight={56}/></View>;
      if (passport.error) return passport.code && OFFLINE_CODES.includes(passport.code) ? <OfflineState onRetry={reload}/> : <ErrorState what="паспорт проекта" detail={passport.error} onRetry={reload}/>;
    }
    const open_ = questions.filter(need => !gone.includes(need.id));
    return <>
      {open_.length ? <View><SectionLabel title="Вопросы агента" count={open_.length}/>{open_.map((need, index) => <EnterRow key={need.id} scope={`passport:${projectId}`} itemKey={need.id} index={index}><NeedRow need={need} canWrite={canWrite} onDone={() => {setGone(previous => [...previous, need.id]); void feed.reload();}}/></EnterRow>)}</View> : null}
      <SectionLabel title="Что известно о проекте"/>
      {rows.map((row, index) => <HairRow key={row.key} first={index === 0} title={row.label} line={passportValueLine(row.value)} lines={2} lineLines={2} chevron onPress={() => open(row)} label={`${row.label}. ${passportValueLine(row.value)}`}/>)}
      {!canWrite ? <View style={s.pad}><LockedNote text="Этот телефон только читает"/></View> : null}
    </>;
  };
  return <View style={ui.screen}>
    <ScreenHeader title="Паспорт проекта" subtitle={name} back={nav.pop}/>
    <ScrollView style={s.fill} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={passport.refreshing} onRefresh={reload} colors={[palette.accent]} tintColor={palette.accent}/>}>{body()}</ScrollView>
    <Sheet visible={!!editing} onClose={() => setEditing(null)} title={editing?.label} footer={canWrite ? <Button title="Сохранить" size="lg" loading={saving} onPress={() => void save()}/> : <LockedNote text="Этот телефон только читает"/>}>
      <TextInput accessibilityLabel={editing?.label} value={draft} onChangeText={setDraft} editable={canWrite} multiline autoFocus={canWrite} placeholder={editing?.hint ?? ''} placeholderTextColor={palette.subtle} selectionColor={palette.accent} maxLength={4000} style={[ui.input, ui.inputMultiline, s.sheetInput]}/>
      {problem ? <Text accessibilityLiveRegion="polite" style={s.problem}>{problem}</Text> : null}
    </Sheet>
  </View>;
}

const s = StyleSheet.create({
  fill: {flex: 1}, content: {paddingBottom: 48}, pad: {paddingHorizontal: 16, paddingTop: 8},
  need: {gap: 8, paddingHorizontal: 16, paddingVertical: 14, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  needHead: {flexDirection: 'row', alignItems: 'center', gap: 8, justifyContent: 'space-between'}, needTitle: {flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '600', color: palette.ink},
  muted: {fontSize: 13, lineHeight: 18, color: palette.muted}, input: {minHeight: 44}, buttons: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  sheetInput: {minHeight: 120, textAlignVertical: 'top'}, problem: {fontSize: 13.5, lineHeight: 19, color: palette.danger},
});
