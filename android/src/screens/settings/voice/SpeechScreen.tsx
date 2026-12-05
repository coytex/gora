import React, {useCallback, useEffect, useState} from 'react';
import {PixelRatio, StyleSheet, Text, View} from 'react-native';
import {useResource} from '../../../api';
import {ListSkeleton} from '../../../components/Skeleton';
import type {VoiceServerView} from '../../../gora/contracts';
import {tts, voiceInput, wake, type TtsSettings, type TtsVoice, type VoiceInputSettings, type WakeStatus} from '../../../gora/voice';
import {read} from '../../../gora/settings/access';
import {rpc} from '../../../gora/settings/rpc';
import {
  AUTO_SPEAK, BARGE_DETAIL, BARGE_LABEL, PAUSE_MAX, PAUSE_MIN, RATES, currentVoiceId, isServerVoice, modelErrorText, modelRow, nearestRate, pauseLabel, rateLabel, recognitionRows, serverVoiceValue,
  stepPause, ttsEngineOf, voiceName,
} from '../../../gora/settings/voice-page';
import {errorText, rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {palette} from '../../../theme';
import {ActionSheet, HairRow, Icon, ProgressBar, useToast} from '../../../ui';
import {ActionRow, InfoRow, NavRow, Note, Section, SettingsPage, SwitchRow, useLink, useSettingsAccess, NEEDS_LINK} from '../kit';
import {VoiceServerScreen} from './VoiceServerScreen';
import {VoicePickerScreen} from './VoicePickerScreen';
import {Choice, PlayButton, ProblemLine, RadioRow, RowWithButton, ValueStepper} from './parts';

/** C37 «Озвучивание и распознавание»: how Gora hears (engine, model, pause, confirmation, barge-in) and which voice reads the answers. */
export function SpeechScreen() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), link = useLink(), {access, can} = useSettingsAccess();
  const [voices, setVoices] = useState<TtsVoice[]>([]), [settings, setSettings] = useState<TtsSettings | null>(null), [input, setInput] = useState<VoiceInputSettings | null>(null);
  const [status, setStatus] = useState<WakeStatus | null>(null), [loaded, setLoaded] = useState(false), [downloadError, setDownloadError] = useState('');
  const [barge, setBarge] = useState(false), [playing, setPlaying] = useState(false), [largeFont] = useState(() => PixelRatio.getFontScale() > 1.3);
  const canServer = can(read('settings'));
  const server = useResource<VoiceServerView>(canServer ? rpcPath('voice.settings', {}) : null, {active, cache: false});
  const load = useCallback(async () => {
    const [list, current, state] = await Promise.all([tts.voices().catch(() => []), tts.settings().catch(() => null), wake.status().catch(() => null)]);
    setVoices(list); setSettings(current); setStatus(state);
    if (voiceInput.available()) setInput(await voiceInput.settings().catch(() => null));
    setLoaded(true);
  }, []);
  useEffect(() => {if (active) void load();}, [active, load]);
  useEffect(() => wake.onStatus(setStatus), []);
  // The offline recognizer becomes selectable as soon as the model has been downloaded.
  useEffect(() => {if (status?.model === 'ready' && voiceInput.available()) void voiceInput.settings().then(setInput).catch(() => {});}, [status?.model]);
  useEffect(() => tts.onEvent(event => {if (event.state !== 'speaking') setPlaying(false);}), []);
  useEffect(() => {if (!playing) return; const timer = setTimeout(() => setPlaying(false), 3500); return () => clearTimeout(timer);}, [playing]);

  const patchInput = async (patch: Parameters<typeof voiceInput.update>[0]) => {
    const before = input;
    if (input) setInput({...input, ...patch} as VoiceInputSettings);
    try {setInput(await voiceInput.update(patch));} catch (failure) {setInput(before); toast.show(errorText(failure), 'error');}
  };
  const patchTts = async (patch: Partial<TtsSettings>) => {
    const before = settings;
    setSettings(current => current ? {...current, ...patch} : current);
    try {setSettings(await tts.setSettings(patch));} catch (failure) {setSettings(before); toast.show(errorText(failure), 'error');}
  };
  const setSpeed = async (rate: number) => {
    await patchTts({rate});
    // The one speed: the phone's synthesis and the server's. The server may refuse (role, link): the phone keeps the speed anyway.
    if (access.canWrite('settings') && !link.offline && canServer) void rpc('voice.updateSettings', {speed: rate}).then(() => server.reload()).catch(() => {});
  };
  const download = async () => {
    setDownloadError('');
    try {await wake.downloadModel();} catch (failure) {setDownloadError(modelErrorText((failure as {code?: string})?.code));}
  };

  const serverVoices = voices.filter(isServerVoice), engine = ttsEngineOf(settings, serverVoices);
  const current = voices.find(voice => voice.id === currentVoiceId(settings, serverVoices)) ?? (engine === 'server' ? serverVoices[0] : undefined);
  const model = modelRow(status, downloadError);
  const preview = () => {if (current) {setPlaying(true); void tts.preview(current.id).catch(failure => {setPlaying(false); toast.show(errorText(failure), 'error');});}};
  const rates = RATES.map(rate => ({value: String(rate), label: rateLabel(rate)}));

  return <SettingsPage title="Озвучивание и распознавание">
    {!loaded ? <ListSkeleton count={4} rowHeight={56} round={false} style={st.skeleton}/> : <>
      {input ? <Section title="Распознавание речи">
        {recognitionRows(input).map((row, index) => <RadioRow key={row.id} first={index === 0} title={row.title} line={row.line} pill={row.pill} selected={input.engine === row.id} disabled={row.disabled} onPress={() => {if (input.engine !== row.id) void patchInput({engine: row.id});}}/>)}
      </Section> : null}

      {wake.available() && model ? <Section>
        {model.kind === 'ready' ? <HairRow first leading={<Icon name="check" size={22} color={palette.success} strokeWidth={2.2}/>} title="Офлайн-модель" line={model.text} lines={2}/>
          : model.kind === 'downloading' ? <View style={st.progress}><Text style={st.progressText}>{model.text}</Text><ProgressBar value={model.percent}/></View>
          : <ActionRow title={model.text} onPress={() => void download()}/>}
        {model.kind === 'missing' && model.problem ? <>
          <ProblemLine text={model.problem}/>
          <ActionRow title="Повторить" onPress={() => void download()}/>
        </> : null}
      </Section> : null}

      {input ? <>
        <Section note="Сколько тишины считать концом фразы">
          <View style={[st.stepRow, largeFont && st.stepColumn]}>
            <Text style={st.stepTitle}>Пауза до отправки</Text>
            <ValueStepper label="Пауза до отправки" value={pauseLabel(input.pauseMs)} lessLabel="Короче пауза" moreLabel="Длиннее пауза" canLess={input.pauseMs > PAUSE_MIN} canMore={input.pauseMs < PAUSE_MAX}
              onLess={() => void patchInput({pauseMs: stepPause(input.pauseMs, -1)})} onMore={() => void patchInput({pauseMs: stepPause(input.pauseMs, 1)})}/>
          </View>
        </Section>
        <Section>
          <SwitchRow first title="Подтверждать перед отправкой" line="Распознанный текст сначала попадает в поле ввода" value={input.confirm} onChange={on => void patchInput({confirm: on})}/>
          <InfoRow title="Перебивать голосом" value={BARGE_LABEL[input.bargeIn]} line={BARGE_DETAIL[input.bargeIn] + (input.headset ? ' Гарнитура подключена.' : '')} lines={2} onPress={() => setBarge(true)}/>
        </Section>
      </> : null}

      <Section title="Озвучивание">
        {serverVoices.length ? <Choice label="Чем озвучивать" value={engine} onChange={value => {void patchTts({engine: value});}} options={[{value: 'server', label: 'Gora (нейросеть)'}, {value: 'system', label: 'Телефон'}]}/>
          : <Note text="Сервер пока не синтезирует речь. Отвечает голос телефона."/>}
        {link.offline && engine === 'server' ? <Note text="Нужна связь с сервером. Пока её нет, говорит голос телефона."/> : null}
        <RowWithButton first={false} row={<NavRow icon="waveform" title="Голос" value={current ? voiceName(current) : settings?.voiceId || 'Системный'} onPress={() => nav.push(<VoicePickerScreen/>)}/>}
          button={current ? <PlayButton label="Прослушать голос" playing={playing} onPress={preview}/> : null}/>
        <View style={st.block}><Text style={st.blockTitle}>Скорость речи</Text></View>
        <Choice label="Скорость речи" value={String(nearestRate(settings?.rate))} onChange={value => void setSpeed(Number(value))} options={rates}/>
        <View style={st.block}><Text style={st.blockTitle}>Озвучивать ответы</Text></View>
        <Choice label="Озвучивать ответы" value={settings?.autoSpeak ?? 'voice'} onChange={value => void patchTts({autoSpeak: value})} options={AUTO_SPEAK}/>
        {!tts.available() ? <Note text="Озвучивание недоступно в этой сборке."/> : null}
      </Section>

      {canServer ? <Section title="На сервере Gora">
        <NavRow first icon="server" title="Голос на сервере" line={link.offline ? NEEDS_LINK : server.error && !server.data ? 'Не удалось прочитать' : serverVoiceValue(server.data ?? null) ?? '…'} onPress={() => nav.push(<VoiceServerScreen/>)}/>
      </Section> : null}
    </>}
    <ActionSheet visible={barge} onClose={() => setBarge(false)} title="Перебивать голосом" actions={(['auto', 'always', 'never'] as const).map(value => ({
      label: BARGE_LABEL[value], detail: BARGE_DETAIL[value], selected: input?.bargeIn === value, onPress: () => void patchInput({bargeIn: value}),
    }))}/>
  </SettingsPage>;
}

const st = StyleSheet.create({
  skeleton: {paddingHorizontal: 16},
  progress: {paddingHorizontal: 16, paddingVertical: 12, gap: 8},
  progressText: {fontSize: 16, lineHeight: 21, color: palette.ink},
  stepRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 16, minHeight: 64},
  stepColumn: {flexDirection: 'column', alignItems: 'flex-start', paddingVertical: 8},
  stepTitle: {flexShrink: 1, fontSize: 16, lineHeight: 21, color: palette.ink},
  block: {paddingHorizontal: 16, paddingTop: 14},
  blockTitle: {fontSize: 16, lineHeight: 21, color: palette.ink},
});
