import React, {useEffect, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {useResource} from '../../../api';
import {ListSkeleton} from '../../../components/Skeleton';
import type {VoiceCloneInfo} from '../../../gora/contracts';
import {roleForbidden} from '../../../gora/device-access';
import {read} from '../../../gora/settings/access';
import {rpc} from '../../../gora/settings/rpc';
import {CLONE_LIMIT, PREPARING, cloneCount, cloneLine, cloneVoiceId} from '../../../gora/settings/voice-page';
import {tts, type TtsSettings} from '../../../gora/voice';
import {errorText, rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {palette} from '../../../theme';
import {ActionSheet, Button, ErrorState, HairRow, Icon, NoAccess, Sheet, StateView, TextField, useConfirm, useToast} from '../../../ui';
import {Note, Section, SettingsPage, useGuard, useLink, useSettingsAccess, NEEDS_LINK} from '../kit';
import {CloneRecordScreen} from './CloneRecordScreen';
import {Letter} from './parts';

/** C39 «Свои голоса»: the owner's cloned voices: listen, make the assistant's voice, rename, delete. A role that only reads may listen. */
export function ClonesScreen() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), link = useLink(), {access} = useSettingsAccess(), confirm = useConfirm();
  const guard = useGuard(read('settings'), 'Свои голоса', 'settings');
  const res = useResource<VoiceCloneInfo[]>(rpcPath('voice.clones.list', {}), {active: active && !guard});
  const [settings, setSettings] = useState<TtsSettings | null>(null), [menu, setMenu] = useState<VoiceCloneInfo | null>(null);
  const [rename, setRename] = useState<{clone: VoiceCloneInfo; name: string} | null>(null), [preparing, setPreparing] = useState<string | null>(null);
  useEffect(() => {if (active) void tts.settings().then(setSettings).catch(() => {});}, [active]);
  useEffect(() => {
    if (!preparing) return;
    const stopAt = setTimeout(() => setPreparing(null), 30_000);
    const off = tts.onEvent(event => {if (event.state !== 'idle') setPreparing(null);});
    return () => {clearTimeout(stopAt); off();};
  }, [preparing]);
  const list = res.data ?? [], writable = access.canWrite('settings') && !link.offline, full = list.length >= CLONE_LIMIT;
  if (guard) return guard;
  if (res.forbidden && !res.data) return <SettingsPage title="Свои голоса"><NoAccess info={res.forbidden} section="Настройки"/></SettingsPage>;

  const fail = (failure: unknown) => toast.show(roleForbidden(failure) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(failure), 'error');
  const listen = (clone: VoiceCloneInfo) => {setPreparing(clone.id); void tts.preview(cloneVoiceId(clone)).catch(failure => {setPreparing(null); toast.show(errorText(failure), 'error');});};
  const makeAssistant = async (clone: VoiceCloneInfo) => {
    try {setSettings(await tts.setSettings({engine: 'server', serverVoiceId: cloneVoiceId(clone)})); toast.show(`Gora говорит голосом «${clone.name}»`, 'success');} catch (failure) {fail(failure);}
  };
  const doRename = async () => {
    if (!rename || !rename.name.trim()) return;
    const target = rename;
    try {await rpc('voice.clones.rename', {id: target.clone.id, name: target.name.trim()}); setRename(null); void res.reload();} catch (failure) {fail(failure);}
  };
  const doDelete = async (clone: VoiceCloneInfo) => {
    try {
      const current = await tts.settings().catch(() => null);
      await rpc('voice.clones.delete', {id: clone.id});
      if (current?.serverVoiceId === cloneVoiceId(clone)) setSettings(await tts.setSettings({engine: 'server', serverVoiceId: null}));
      void res.reload();
    } catch (failure) {fail(failure);}
  };
  const record = () => nav.push(<CloneRecordScreen/>);

  return <SettingsPage title="Свои голоса" subtitle={res.data ? cloneCount(list.length) : undefined} onRefresh={() => void res.reload()} refreshing={res.refreshing}
    footer={access.canWrite('settings') && list.length > 0 ? <View style={st.footer}>
      <Button title="Записать голос" icon="mic" size="lg" disabled={full || link.offline} onPress={record}/>
      {full ? <Text style={st.reason}>Уже {CLONE_LIMIT} голосов: удалите один, чтобы записать новый.</Text> : link.offline ? <Text style={st.reason}>{NEEDS_LINK}</Text> : null}
    </View> : null}>
    {res.loading && !res.data ? <ListSkeleton count={3} rowHeight={60} round={false} style={st.skeleton}/> : null}
    {res.error && !res.data ? <ErrorState what="свои голоса" detail={res.error} onRetry={() => void res.reload()}/> : null}
    {res.data && !list.length ? <StateView icon="waveform" title="Свой голос" detail="Запишите 10–30 секунд, и Gora заговорит им."
      action={access.canWrite('settings') ? <Button title="Записать голос" icon="mic" disabled={link.offline} onPress={record}/> : undefined}/> : null}
    {list.length ? <Section note="Голос готовится дольше обычного: первая фраза звучит через 6–13 секунд.">
      {list.map((clone, index) => {
        const used = settings?.serverVoiceId === cloneVoiceId(clone);
        return <HairRow key={clone.id} first={index === 0} title={clone.name} line={preparing === clone.id ? PREPARING : cloneLine(clone)} lines={2} label={`${clone.name}${used ? ', голос ассистента' : ''}`}
          leading={<Letter name={clone.name}/>} onPress={() => setMenu(clone)}
          trailing={used ? <Icon name="check" size={20} color={palette.accent} strokeWidth={2.2}/> : undefined} chevron={!used}/>;
      })}
    </Section> : null}
    {link.offline && list.length ? <Note text={NEEDS_LINK}/> : null}

    <ActionSheet visible={!!menu} onClose={() => setMenu(null)} title={menu?.name} actions={menu ? [
      {label: 'Прослушать', detail: 'Готовим голос… 6–13 с до первого звука', icon: 'play', onPress: () => listen(menu)},
      ...(access.canWrite('settings') ? [{label: 'Сделать голосом ассистента', icon: 'check' as const, selected: settings?.serverVoiceId === cloneVoiceId(menu), onPress: () => void makeAssistant(menu)}] : []),
      ...(writable ? [
        {label: 'Переименовать', icon: 'edit' as const, onPress: () => setRename({clone: menu, name: menu.name})},
        {label: 'Удалить', icon: 'trash' as const, danger: true, onPress: () => confirm.ask({title: `Удалить голос «${menu.name}»?`, text: 'Голос и его запись будут удалены с сервера.', confirm: 'Удалить голос', danger: true, onConfirm: () => void doDelete(menu)})},
      ] : []),
    ] : []}/>
    <Sheet visible={!!rename} onClose={() => setRename(null)} title="Переименовать голос" footer={<Button title="Сохранить" size="lg" disabled={!rename?.name.trim()} onPress={() => void doRename()}/>}>
      <TextField value={rename?.name ?? ''} onChangeText={value => setRename(current => current ? {...current, name: value} : current)} autoFocus maxLength={60} accessibilityLabel="Название голоса"/>
    </Sheet>
    {confirm.sheet}
  </SettingsPage>;
}
const st = StyleSheet.create({
  skeleton: {paddingHorizontal: 16},
  footer: {paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16, gap: 8, backgroundColor: palette.bg},
  reason: {fontSize: 13, lineHeight: 18, color: palette.muted, textAlign: 'center'},
});
