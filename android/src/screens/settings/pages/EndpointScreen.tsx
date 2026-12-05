import React, {useEffect, useRef, useState} from 'react';
import {AppState, Pressable, StyleSheet, Text, View} from 'react-native';
import {invalidate} from '../../../api';
import {errorText} from '../../../native';
import {useNav} from '../../../nav';
import {roleForbidden} from '../../../gora/device-access';
import {palette} from '../../../theme';
import {useSecureScreen} from '../../../gora/secure-screen';
import {SECRET_NOTE} from '../../../gora/settings/providers';
import {emptyEndpoint, endpointChanged, endpointDraft, endpointValid, isPrivateHost, toSave, toggleModel, urlError, type EndpointDraft} from '../../../gora/settings/endpoint';
import type {OpenAICompatibleEndpoint} from '../../../gora/contracts';
import {rpc} from '../../../gora/settings/rpc';
import {read} from '../../../gora/settings/access';
import {Button, Icon, Pill, Skeleton, TextField, useConfirm, useToast} from '../../../ui';
import {ActionRow, InfoRow, Note, ReadOnlyLine, Section, SettingsPage, SwitchRow, useGuard, useLink, useSettingsAccess, NEEDS_LINK} from '../kit';
import {RedLine} from '../parts';

/** The last unsaved form of a new endpoint, without its key: it comes back silently (area spec C §0.2). */
let newDraft: EndpointDraft | null = null;
export const resetEndpointDraft = () => {newDraft = null;};

/**
 * C17 «OpenAI-совместимый эндпоинт»: a name, an address and an optional key; «Получить список моделей» reads the models of the
 * address (a new endpoint is saved first: the server lists the models of a saved one); the owner picks which models show up and the
 * default one. The key leaves once and never comes back (`hasApiKey`).
 */
export function EndpointScreen({endpoint}: {endpoint?: OpenAICompatibleEndpoint}) {
  const nav = useNav(), toast = useToast(), link = useLink(), confirm = useConfirm(), {access} = useSettingsAccess();
  const guard = useGuard(read('settings'), endpoint ? endpoint.name : 'Новый эндпоинт', 'settings');
  const base = useRef<EndpointDraft>(endpoint ? endpointDraft(endpoint) : emptyEndpoint()).current;
  const [draft, setDraft] = useState<EndpointDraft>(endpoint ? base : newDraft ?? base);
  const [id, setId] = useState<string | undefined>(endpoint?.id), [names, setNames] = useState<Record<string, string>>({});
  const [phase, setPhase] = useState<'idle' | 'loading' | 'ready' | 'empty' | 'error'>(endpoint ? 'ready' : 'idle'), [warning, setWarning] = useState(''), [urlProblem, setUrlProblem] = useState('');
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState(''), [touched, setTouched] = useState(false), [replacing, setReplacing] = useState(!endpoint?.hasApiKey), [fetched, setFetched] = useState(false);
  const can = access.canWrite('settings') && !link.offline, readonly = !access.canWrite('settings');
  useSecureScreen(true);
  useEffect(() => {if (!endpoint) newDraft = {...draft, apiKey: ''};}, [draft, endpoint]);
  useEffect(() => {const sub = AppState.addEventListener('change', next => {if (next !== 'active') setDraft(previous => ({...previous, apiKey: ''}));}); return () => sub.remove();}, []);
  const set = (patch: Partial<EndpointDraft>) => {setDraft(previous => ({...previous, ...patch})); setFailure('');};
  const fail = (error: unknown) => roleForbidden(error) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(error);

  const loadModels = async () => {
    setTouched(true);
    if (!endpointValid(draft)) return;
    setPhase('loading'); setWarning(''); setUrlProblem(''); setFailure('');
    try {
      let target = id;
      if (!target) {const saved = await rpc('openaiCompatible.save', toSave(draft)); target = saved.id; setId(saved.id); invalidate('providers');}
      else if (endpointChanged(draft, base) && (draft.apiKey || draft.baseUrl !== base.baseUrl)) {await rpc('openaiCompatible.save', toSave(draft, target)); invalidate('providers');}
      const result = await rpc('openaiCompatible.models', {id: target});
      if (result.unreachable) {setPhase('error'); setUrlProblem('Сервер по этому адресу не отвечает. Проверьте адрес и связь'); return;}
      const list = result.models.map(model => model.id);
      setNames(Object.fromEntries(result.models.map(model => [model.id, model.name || model.id])));
      setWarning(result.warning ?? '');
      setFetched(true);
      setDraft(previous => {const keep = previous.shown.filter(model => list.includes(model)); const shown = keep.length ? keep : list; return {...previous, models: list, shown, defaultModel: previous.defaultModel && shown.includes(previous.defaultModel) ? previous.defaultModel : shown[0] ?? null, apiKey: ''};});
      setPhase(list.length ? 'ready' : 'empty');
    } catch (error) {setPhase('error'); setUrlProblem(fail(error));}
  };
  const submit = async () => {
    setTouched(true);
    if (!endpointValid(draft) || !can) return;
    setBusy(true); setFailure('');
    try {await rpc('openaiCompatible.save', toSave(draft, id, fetched)); invalidate('providers'); newDraft = null; toast.show(endpoint || id ? 'Сохранено' : 'Эндпоинт добавлен', 'success'); nav.pop();}
    catch (error) {setFailure(fail(error)); setBusy(false);}
  };
  const remove = () => confirm.ask({title: `Удалить эндпоинт «${draft.name || endpoint?.name}»?`, text: 'Модели этого эндпоинта пропадут из выбора.', confirm: 'Удалить эндпоинт', danger: true, onConfirm: () => void (async () => {
    try {await rpc('openaiCompatible.remove', {id: id!}); invalidate('providers'); toast.show('Эндпоинт удалён', 'success'); nav.pop();} catch (error) {toast.show(fail(error), 'error');}
  })()});
  if (guard) return guard;
  const nameError = touched && !draft.name.trim() ? 'Введите название' : undefined, addressError = touched || draft.baseUrl ? urlError(draft.baseUrl) : undefined;
  const local = !!draft.baseUrl && isPrivateHost(draft.baseUrl);
  const changed = endpoint || id ? endpointChanged(draft, base) || fetched : draft.name.trim().length > 0 || draft.baseUrl.trim().length > 0;
  const footer = readonly ? undefined : <View style={st.footer}>
    {failure ? <RedLine text={failure}/> : null}
    {link.offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}
    <Button title="Сохранить" size="lg" loading={busy} disabled={!can || !changed} onPress={() => void submit()}/>
  </View>;
  return <SettingsPage title={endpoint ? endpoint.name : 'Новый эндпоинт'} footer={footer}>
    <View style={st.form}>
      <TextField label="Название" value={draft.name} onChangeText={text => set({name: text})} editable={!readonly} error={nameError}/>
      <TextField label="Адрес" value={draft.baseUrl} onChangeText={text => set({baseUrl: text})} editable={!readonly} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://…/v1 или http://127.0.0.1:8000/v1" error={addressError || urlProblem || undefined} style={st.mono}/>
      {!replacing && endpoint?.hasApiKey ? <InfoRow icon="key" title="API-ключ" value="Задан" line={readonly ? undefined : 'Нажмите, чтобы заменить'} onPress={readonly ? undefined : () => setReplacing(true)}/>
        : <TextField label="API-ключ" value={draft.apiKey} onChangeText={text => set({apiKey: text})} editable={!readonly} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" hint={`${local ? 'Для локальных необязателен. ' : ''}${SECRET_NOTE}`}/>}
      {local ? <View style={st.local}><Pill label="Локальный" tone="info"/><Text style={st.muted}>Модель работает на вашем сервере</Text></View> : null}
    </View>
    {!readonly ? <ActionRow title={phase === 'loading' ? 'Читаем список…' : id || endpoint ? 'Получить список моделей' : 'Сохранить и получить список моделей'} disabled={!can || phase === 'loading' || !endpointValid(draft)} onPress={() => void loadModels()} line={link.offline ? NEEDS_LINK : undefined}/> : null}
    {phase === 'loading' ? <View style={{paddingHorizontal: 16}}><Skeleton height={44} count={3}/></View> : null}
    {phase === 'empty' ? <Note text="Моделей не нашли. Проверьте адрес и ключ"/> : null}
    {warning ? <Text style={st.warning}>{warning}</Text> : null}
    {phase === 'ready' && draft.models.length ? <Section title="Показывать в выборе" note="Отметка включает модель в выбор. Кружок справа выбирает модель по умолчанию.">
      {draft.models.map((model, index) => <ModelRow key={model} first={index === 0} name={names[model] ?? model} on={draft.shown.includes(model)} dflt={draft.defaultModel === model} disabled={readonly}
        onToggle={() => setDraft(previous => toggleModel(previous, model))} onDefault={() => set({defaultModel: model})}/>)}
    </Section> : null}
    <Section>{readonly ? <InfoRow title="Включён" value={draft.enabled ? 'Да' : 'Нет'}/> : <SwitchRow first title="Включён" value={draft.enabled} onChange={on => set({enabled: on})}/>}</Section>
    {endpoint && access.canWrite('settings') ? <><View style={st.rule}/><ActionRow danger title="Удалить эндпоинт" disabled={!can} onPress={remove}/></> : null}
    {readonly ? <ReadOnlyLine/> : null}
    {confirm.sheet}
  </SettingsPage>;
}

function ModelRow({name, on, dflt, first, disabled, onToggle, onDefault}: {name: string; on: boolean; dflt: boolean; first: boolean; disabled?: boolean; onToggle: () => void; onDefault: () => void}) {
  return <View style={[st.model, !first && st.modelRule]}>
    <Pressable accessibilityRole="checkbox" accessibilityLabel={name} accessibilityState={{checked: on, disabled}} disabled={disabled} onPress={onToggle} style={st.modelMain}>
      <View style={[st.box, on && st.boxOn]}>{on ? <Icon name="check" size={16} color="#FFFFFF" strokeWidth={2.4}/> : null}</View>
      <Text numberOfLines={2} style={st.modelName}>{name}</Text>
    </Pressable>
    {on ? <Pressable accessibilityRole="radio" accessibilityLabel={`${name}: по умолчанию`} accessibilityState={{selected: dflt, disabled}} disabled={disabled} hitSlop={8} onPress={onDefault} style={st.radioHit}>
      <View style={[st.radio, dflt && st.radioOn]}>{dflt ? <View style={st.dot}/> : null}</View>
    </Pressable> : null}
  </View>;
}
const st = StyleSheet.create({
  form: {paddingHorizontal: 16, paddingTop: 12, gap: 16}, mono: {fontFamily: 'monospace', fontSize: 15},
  local: {gap: 6, alignItems: 'flex-start'}, muted: {fontSize: 13, lineHeight: 18, color: palette.muted},
  warning: {fontSize: 13, lineHeight: 18, color: palette.warning, paddingHorizontal: 16, paddingTop: 8},
  model: {flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingLeft: 16, paddingRight: 8}, modelRule: {borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  modelMain: {flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48}, modelName: {flex: 1, fontSize: 16, lineHeight: 21, color: palette.ink},
  box: {width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: palette.lineStrong, alignItems: 'center', justifyContent: 'center'}, boxOn: {backgroundColor: palette.accent, borderColor: palette.accent},
  radioHit: {width: 44, height: 44, alignItems: 'center', justifyContent: 'center'},
  radio: {width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: palette.lineStrong, alignItems: 'center', justifyContent: 'center'}, radioOn: {borderColor: palette.accent},
  dot: {width: 10, height: 10, borderRadius: 5, backgroundColor: palette.accent},
  rule: {height: StyleSheet.hairlineWidth, backgroundColor: palette.line, marginTop: 12},
  footer: {paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg}, footNote: {fontSize: 13, color: palette.muted, textAlign: 'center'},
});
