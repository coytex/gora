import React, {useEffect, useState} from 'react';
import {AppState, StyleSheet, View} from 'react-native';
import {useResource} from '../../../api';
import {ListSkeleton} from '../../../components/Skeleton';
import type {AsrEngineId, TtsEngineId, VoiceKeyProvider, VoiceServerView} from '../../../gora/contracts';
import {roleForbidden} from '../../../gora/device-access';
import {useSecureScreen} from '../../../gora/secure-screen';
import {read} from '../../../gora/settings/access';
import {rpc} from '../../../gora/settings/rpc';
import {
  ASR_LABEL, ASR_ORDER, ELEVEN_MODELS, KEY_ROWS, KEY_STATE, SECRET_NOTE, TTS_LABEL, TTS_ORDER, engineMark, formOf, formPatch, formProblem, keyProblem, urlProblem, type ServerForm,
} from '../../../gora/settings/voice-page';
import {errorText, rpcPath} from '../../../native';
import {useScreenActive} from '../../../nav';
import {palette} from '../../../theme';
import {ActionSheet, Button, ErrorState, HairRow, Icon, NoAccess, TextField, useConfirm, useToast} from '../../../ui';
import {animateLayout} from '../../../motion';
import {InfoRow, Note, ReadOnlyLine, Section, SettingsPage, useGuard, useLink, useSettingsAccess, NEEDS_LINK} from '../kit';

/** C38 «Голос на сервере»: the engines of recognition and synthesis, the keys of their providers (never shown again), the extras. */
export function VoiceServerScreen() {
  const active = useScreenActive(), toast = useToast(), link = useLink(), {access} = useSettingsAccess(), confirm = useConfirm();
  const guard = useGuard(read('settings'), 'Голос на сервере', 'settings');
  const res = useResource<VoiceServerView>(rpcPath('voice.settings', {}), {active: active && !guard, cache: false});
  const [menu, setMenu] = useState<'asr' | 'tts' | 'model' | null>(null), [openKey, setOpenKey] = useState<VoiceKeyProvider | null>(null), [secret, setSecret] = useState('');
  const [secretError, setSecretError] = useState(''), [busy, setBusy] = useState<string | null>(null), [more, setMore] = useState(false), [form, setForm] = useState<ServerForm | null>(null);
  const can = access.canWrite('settings') && !link.offline, view = res.data;
  useSecureScreen(openKey !== null);
  // A secret on the field is wiped when the app goes to the background.
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {if (state !== 'active') {setSecret(''); setSecretError('');}});
    return () => sub.remove();
  }, []);
  useEffect(() => {if (view && !form) setForm(formOf(view.settings));}, [view, form]);
  if (guard) return guard;
  if (res.forbidden && !view) return <SettingsPage title="Голос на сервере"><NoAccess info={res.forbidden} section="Настройки"/></SettingsPage>;

  const write = async <T,>(label: string, run: () => Promise<VoiceServerView>, after?: (next: VoiceServerView) => T) => {
    setBusy(label);
    try {const next = await run(); res.setData(() => next); after?.(next); return true;}
    catch (failure) {toast.show(roleForbidden(failure) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(failure), 'error'); return false;}
    finally {setBusy(null);}
  };
  const chooseEngine = (kind: 'asr' | 'tts', value: string) => void write(kind, () => rpc('voice.updateSettings', kind === 'asr' ? {asrEngine: value as AsrEngineId | 'auto'} : {ttsEngine: value as TtsEngineId | 'auto'}));
  const toggleKey = (id: VoiceKeyProvider) => {animateLayout(); setSecret(''); setSecretError(''); setOpenKey(current => current === id ? null : id);};
  const saveKey = async (id: VoiceKeyProvider) => {
    const problem = keyProblem(secret);
    if (problem) {setSecretError(problem); return;}
    if (await write(`key:${id}`, () => rpc('voice.setKey', {provider: id, value: secret.trim()}))) {setSecret(''); setOpenKey(null);}
  };
  const removeKey = async (id: VoiceKeyProvider) => {if (await write(`key:${id}`, () => rpc('voice.setKey', {provider: id, value: ''}))) {setSecret(''); setOpenKey(null);}};
  const patch = view && form ? formPatch(formOf(view.settings), form) : null, problem = form ? formProblem(form) : null;
  const saveForm = () => {if (patch && !problem) void write('form', () => rpc('voice.updateSettings', patch), next => setForm(formOf(next.settings)));};
  const mark = (kind: 'asr' | 'tts', id: string) => engineMark(kind, id, view);
  const model = ELEVEN_MODELS.find(item => item.value === form?.elevenLabsModel);

  return <SettingsPage title="Голос на сервере" onRefresh={() => void res.reload()} refreshing={res.refreshing}>
    {res.loading && !view ? <ListSkeleton count={5} rowHeight={56} round={false} style={st.skeleton}/> : null}
    {res.error && !view ? <ErrorState what="голос на сервере" detail={res.error} onRetry={() => void res.reload()}/> : null}
    {view ? <>
      <Section>
        <InfoRow first title="Распознавание речи" value={ASR_LABEL[view.settings.asrEngine]} line={mark('asr', view.settings.asrEngine) ?? undefined} onPress={can ? () => setMenu('asr') : undefined}/>
        <InfoRow title="Синтез речи" value={TTS_LABEL[view.settings.ttsEngine]} line={mark('tts', view.settings.ttsEngine) ?? undefined} onPress={can ? () => setMenu('tts') : undefined}/>
      </Section>

      <Section title="Ключи" note={SECRET_NOTE}>
        {KEY_ROWS.map((row, index) => <View key={row.id}>
          <HairRow first={index === 0} title={row.title} lines={2} label={`${row.title}: ${KEY_STATE(view.keys[row.id])}`} onPress={can ? () => toggleKey(row.id) : undefined}
            trailing={<View style={st.keyEnd}><Icon name={view.keys[row.id] ? 'check' : 'close'} size={18} color={view.keys[row.id] ? palette.success : palette.subtle}/><Icon name={openKey === row.id ? 'chevron-down' : 'chevron-right'} size={18} color={palette.subtle}/></View>} value={KEY_STATE(view.keys[row.id])}/>
          {openKey === row.id ? <View style={st.field}>
            <TextField label={view.keys[row.id] ? 'Заменить' : row.hint} value={secret} onChangeText={value => {setSecret(value); setSecretError('');}} secureTextEntry autoCorrect={false} autoCapitalize="none" autoComplete="off" importantForAutofill="no" error={secretError || undefined} hint={view.keys[row.id] ? 'Задан. Значение назад не приходит.' : undefined}/>
            <View style={st.buttons}>
              <Button title="Сохранить" loading={busy === `key:${row.id}`} disabled={!secret.trim() || !!busy} onPress={() => void saveKey(row.id)}/>
              {view.keys[row.id] ? <Button title="Удалить ключ" variant="secondary" disabled={!!busy} onPress={() => confirm.ask({title: `Удалить ключ ${row.title}?`, text: 'Ключ стирается с сервера. Вернуть его нельзя, придётся ввести заново.', confirm: 'Удалить ключ', danger: true, onConfirm: () => void removeKey(row.id)})}/> : null}
            </View>
          </View> : null}
        </View>)}
      </Section>

      <Section>
        <HairRow first title="Дополнительно" chevron={false} trailing={<Icon name={more ? 'chevron-down' : 'chevron-right'} size={18} color={palette.subtle}/>} onPress={() => {animateLayout(); setMore(value => !value);}} label={`Дополнительно, ${more ? 'развёрнуто' : 'свёрнуто'}`}/>
        {more && form ? <View style={st.extra}>
          <TextField label="Подсказка по интонации" hint="Как говорить: спокойно, бодро. Работает у OpenAI." value={form.ttsInstructions} onChangeText={value => setForm({...form, ttsInstructions: value})} editable={can} multiline maxLength={1000}/>
          <View style={st.bleed}><InfoRow first title="Модель ElevenLabs" value={model?.label} line={model?.detail} onPress={can ? () => setMenu('model') : undefined}/></View>
          <TextField label="Свой голосовой сервер" hint="Адрес в виде https://…" value={form.localUrl} onChangeText={value => setForm({...form, localUrl: value})} editable={can} autoCapitalize="none" autoCorrect={false} keyboardType="url" error={urlProblem(form.localUrl) ?? undefined}/>
          <TextField label="Модель распознавания" value={form.localAsrModel} onChangeText={value => setForm({...form, localAsrModel: value})} editable={can} autoCapitalize="none" autoCorrect={false}/>
          <TextField label="Модель синтеза" value={form.localTtsModel} onChangeText={value => setForm({...form, localTtsModel: value})} editable={can} autoCapitalize="none" autoCorrect={false}/>
          <TextField label="Адрес «живого голоса»" hint="Адрес в виде https://…" value={form.emotiveUrl} onChangeText={value => setForm({...form, emotiveUrl: value})} editable={can} autoCapitalize="none" autoCorrect={false} keyboardType="url" error={urlProblem(form.emotiveUrl) ?? undefined}/>
          {can ? <Button title="Сохранить" loading={busy === 'form'} disabled={!patch || !!problem || !!busy} onPress={saveForm}/> : null}
        </View> : null}
        {link.offline ? <Note text={NEEDS_LINK}/> : null}
        {!access.canWrite('settings') ? <ReadOnlyLine/> : null}
      </Section>
    </> : null}

    <ActionSheet visible={menu === 'asr'} onClose={() => setMenu(null)} title="Распознавание речи" actions={ASR_ORDER.map(id => ({label: ASR_LABEL[id], detail: mark('asr', id) ?? (id === 'auto' ? 'Сервер выберет сам' : undefined), selected: view?.settings.asrEngine === id, onPress: () => chooseEngine('asr', id)}))}/>
    <ActionSheet visible={menu === 'tts'} onClose={() => setMenu(null)} title="Синтез речи" actions={TTS_ORDER.map(id => ({label: TTS_LABEL[id], detail: mark('tts', id) ?? (id === 'auto' ? 'Сервер выберет сам' : undefined), selected: view?.settings.ttsEngine === id, onPress: () => chooseEngine('tts', id)}))}/>
    <ActionSheet visible={menu === 'model'} onClose={() => setMenu(null)} title="Модель ElevenLabs" actions={ELEVEN_MODELS.map(item => ({label: item.label, detail: item.detail, selected: form?.elevenLabsModel === item.value, onPress: () => form && setForm({...form, elevenLabsModel: item.value})}))}/>
    {confirm.sheet}
  </SettingsPage>;
}
const st = StyleSheet.create({
  skeleton: {paddingHorizontal: 16},
  keyEnd: {flexDirection: 'row', alignItems: 'center', gap: 6},
  field: {paddingHorizontal: 16, paddingBottom: 12, gap: 12},
  buttons: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  extra: {paddingHorizontal: 16, paddingBottom: 12, gap: 12},
  bleed: {marginHorizontal: -16},
});
