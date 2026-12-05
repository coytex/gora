import React, {useEffect, useState} from 'react';
import {StyleSheet, View} from 'react-native';
import {useResource} from '../../../api';
import {ListSkeleton} from '../../../components/Skeleton';
import type {VoiceCloneInfo} from '../../../gora/contracts';
import {clones as cloneNative, tts, type TtsSettings, type TtsVoice} from '../../../gora/voice';
import {read} from '../../../gora/settings/access';
import {PREPARING, currentVoiceId, groupVoices, isServerVoice, voiceLineOf, voiceName} from '../../../gora/settings/voice-page';
import {errorText, rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {palette} from '../../../theme';
import {HairRow, Icon, useToast} from '../../../ui';
import {Note, Section, SettingsPage, useSettingsAccess} from '../kit';
import {ClonesScreen} from './ClonesScreen';
import {Letter, PlayButton, RowWithButton} from './parts';

/**
 * C37a «Голос»: Gora's neural voices (women, men), the expressive ones, the owner's own and the phone's. A row chooses the voice and plays a
 * sample; the round button only plays it. The chosen id goes to the native settings as `serverVoiceId`.
 */
export function VoicePickerScreen() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), {can} = useSettingsAccess();
  const [voices, setVoices] = useState<TtsVoice[] | null>(null), [settings, setSettings] = useState<TtsSettings | null>(null);
  const [playing, setPlaying] = useState<string | null>(null), [preparing, setPreparing] = useState<string | null>(null);
  const canClones = can(read('settings')) && cloneNative.available();
  const cloneList = useResource<VoiceCloneInfo[]>(canClones ? rpcPath('voice.clones.list', {}) : null, {active, cache: false});
  useEffect(() => {if (active) void Promise.all([tts.voices().catch(() => []), tts.settings().catch(() => null)]).then(([list, current]) => {setVoices(list); setSettings(current);});}, [active]);
  // A sample of a live voice takes 6–13 s to start: «Готовим голос…» until the first sound.
  useEffect(() => tts.onEvent(event => {
    if (event.state === 'speaking') setPreparing(null);
    if (event.state === 'done' || event.state === 'stopped' || event.state === 'error' || event.state === 'idle') {setPreparing(null); setPlaying(null);}
  }), []);
  useEffect(() => {if (!playing) return; const timer = setTimeout(() => {setPlaying(null); setPreparing(null);}, 30_000); return () => clearTimeout(timer);}, [playing]);

  const groups = groupVoices(voices ?? [], cloneList.data ?? []);
  const serverVoices = (voices ?? []).filter(isServerVoice), currentId = currentVoiceId(settings, serverVoices);
  const play = (voice: TtsVoice) => {
    if (playing === voice.id) {setPlaying(null); setPreparing(null); void tts.stop(); return;}
    setPlaying(voice.id); setPreparing(voice.group === 'emotive' || voice.group === 'clone' ? voice.id : null); void tts.preview(voice.id);
  };
  const pick = async (voice: TtsVoice) => {
    const before = settings;
    setSettings(current => ({...(current ?? {voiceId: null, rate: 1, autoSpeak: 'voice'}), ...(isServerVoice(voice) ? {engine: 'server', serverVoiceId: voice.id} : {engine: 'system', voiceId: voice.id})} as TtsSettings));
    try {setSettings(await tts.setSettings(isServerVoice(voice) ? {engine: 'server', serverVoiceId: voice.id} : {engine: 'system', voiceId: voice.id})); play(voice);}
    catch (failure) {setSettings(before); toast.show(errorText(failure), 'error');}
  };
  const row = (voice: TtsVoice, index: number) => {
    const name = voiceName(voice), selected = voice.id === currentId, busy = preparing === voice.id;
    return <RowWithButton key={voice.id} first={index === 0}
      row={<HairRow first={index === 0} title={name} line={busy ? PREPARING : voiceLineOf(voice) || undefined} lines={2} lineLines={2} label={`${name}${selected ? ', выбран' : ''}`}
        leading={<Letter name={name} male={voice.gender === 'male'}/>} onPress={() => void pick(voice)} trailing={selected ? <Icon name="check" size={20} color={palette.accent} strokeWidth={2.2}/> : <View style={{width: 20}}/>}/>}
      button={<PlayButton label={`Прослушать: ${name}`} playing={playing === voice.id} onPress={() => play(voice)}/>}/>;
  };
  return <SettingsPage title="Голос">
    {voices === null ? <ListSkeleton count={5} rowHeight={56} round style={st.skeleton}/> : <>
      {groups.female.length ? <Section title="Gora · женские">{groups.female.map(row)}</Section> : null}
      {groups.male.length ? <Section title="Gora · мужские" note="Голоса Gora синтезируются на вашем сервере. Нажмите на голос, чтобы выбрать его и услышать пример.">{groups.male.map(row)}</Section> : null}
      {groups.emotive.length ? <Section title="Живой голос (медленнее, с эмоциями)" note="Говорит с интонацией и эмоциями. Первая фраза готовится 6–13 секунд, остальное длинного ответа читает быстрый голос Gora.">{groups.emotive.map(row)}</Section> : null}
      {canClones && groups.female.length + groups.male.length + groups.emotive.length > 0 ? <Section title="Свой голос" note="Голос по вашей записи 10–30 секунд. Готовится как живой голос.">
        {groups.own.map(row)}
        <HairRow first={!groups.own.length} icon="plus" title={groups.own.length ? 'Добавить или изменить' : 'Создать свой голос'} line={groups.own.length ? undefined : 'Запишите 10–30 секунд, и Gora заговорит вашим голосом'} lines={2} chevron onPress={() => nav.push(<ClonesScreen/>)}/>
      </Section> : null}
      {groups.phone.length ? <Section title="Голоса телефона" note="Работают и без связи. Дополнительные голоса ставятся в настройках Android, в разделе «Синтез речи».">{groups.phone.map(row)}</Section> : null}
      {!voices.length ? <Note text="Голоса пока не загрузились. Откройте страницу ещё раз."/> : null}
    </>}
  </SettingsPage>;
}
const st = StyleSheet.create({skeleton: {paddingHorizontal: 16}, end: {flexDirection: 'row', alignItems: 'center', gap: 8}});
