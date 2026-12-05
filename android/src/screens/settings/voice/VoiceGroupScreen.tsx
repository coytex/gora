import React, {useCallback, useEffect, useState} from 'react';
import {Linking, NativeModules} from 'react-native';
import {useResource} from '../../../api';
import type {VocabularyWire, VoiceCloneInfo} from '../../../gora/contracts';
import {assistant} from '../../../gora/assistant';
import {device} from '../../../gora/device';
import {read} from '../../../gora/settings/access';
import {clonesLine, isServerVoice, speechLine, voiceName, wakeLine, wordsLine, currentVoiceId} from '../../../gora/settings/voice-page';
import {UNREADABLE} from '../../../gora/settings/summary';
import {tts, voiceInput, wake, type TtsSettings, type TtsVoice, type VoiceInputSettings, type WakeStatus} from '../../../gora/voice';
import {rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {useToast} from '../../../ui';
import {NavRow, Section, SettingsPage, SwitchRow, useLink, useSettingsAccess} from '../kit';
import {Spinner} from '../spinner';
import {ClonesScreen} from './ClonesScreen';
import {SpeechScreen} from './SpeechScreen';
import {VocabularyScreen} from './VocabularyScreen';
import {WakeScreen} from './WakeScreen';

type AssistantRole = {available: boolean; held: boolean};
const voiceModule = () => NativeModules.GoraVoice as {assistantRole(): Promise<AssistantRole>; requestAssistantRole(): Promise<AssistantRole>} | undefined;
type Phone = {settings: TtsSettings | null; voices: TtsVoice[]; input: VoiceInputSettings | null; wake: WakeStatus | null};

/** C36 «Голос и ассистент»: how Gora hears and speaks, the wake phrase, the assistant over other apps, the place it may use. */
export function VoiceGroupScreen() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), link = useLink(), {can} = useSettingsAccess();
  const [phone, setPhone] = useState<Phone | null>(null), [failed, setFailed] = useState(false), [role, setRole] = useState<AssistantRole | null>(null), [asking, setAsking] = useState(false);
  const [place, setPlace] = useState<{location: string; share: boolean} | null>(null);
  const withServer = can(read('settings'));
  const clones = useResource<VoiceCloneInfo[]>(withServer ? rpcPath('voice.clones.list', {}) : null, {active});
  const words = useResource<VocabularyWire[] | null>(withServer ? rpcPath('voice.vocabulary.list', {}) : null, {active});
  const load = useCallback(async () => {
    try {
      const [settings, voices, state] = await Promise.all([tts.settings(), tts.voices(), wake.status().catch(() => null)]);
      setPhone({settings, voices, wake: state, input: voiceInput.available() ? await voiceInput.settings().catch(() => null) : null});
      setFailed(false);
    } catch {setFailed(true);}
    void voiceModule()?.assistantRole().then(setRole).catch(() => {});
    void device.status().then(status => setPlace({location: status.permission, share: status.shareLocation})).catch(() => {});
  }, []);
  useEffect(() => {if (active) void load();}, [active, load]);
  useEffect(() => wake.onStatus(state => setPhone(current => current ? {...current, wake: state} : current)), []);

  const serverVoices = (phone?.voices ?? []).filter(isServerVoice);
  const current = phone ? phone.voices.find(voice => voice.id === currentVoiceId(phone.settings, serverVoices)) ?? (phone.settings?.engine !== 'system' ? serverVoices[0] : undefined) : undefined;
  const speech = failed ? UNREADABLE : phone ? speechLine({voice: current ? voiceName(current) : null, recognizer: phone.input?.engine ?? null, offline: link.offline, serverVoice: !!current && isServerVoice(current)}).text : '…';
  const wakeShown = failed ? {text: UNREADABLE, tone: 'muted' as const} : wakeLine(phone?.wake ?? null);
  const userWords = words.data ? words.data.filter(item => item.source === 'user').length : null;

  async function makeAssistant() {
    setAsking(true);
    try {
      const next = await voiceModule()?.requestAssistantRole().catch(() => null);
      if (next) setRole(next);
      // The system gave no dialog: its own page for the voice assistant opens instead.
      if (!next?.held) await Linking.sendIntent('android.settings.VOICE_INPUT_SETTINGS').catch(() => Linking.openSettings());
    } finally {setAsking(false);}
  }
  async function toggleLocation(on: boolean) {
    const before = place;
    setPlace(current => current ? {...current, share: on} : current);
    try {
      if (on && place?.location !== 'granted') {
        const next = await device.requestLocation();
        if (next.permission !== 'granted') {setPlace(before ? {...before, share: false} : before); toast.show('Разрешите доступ к местоположению в настройках Android', 'error'); await device.setShareLocation(false); return;}
      }
      await device.setShareLocation(on);
      const status = await device.status(); setPlace({location: status.permission, share: status.shareLocation});
    } catch {setPlace(before); toast.show('Не удалось изменить. Попробуйте ещё раз', 'error');}
  }
  const hasRole = voiceModule() !== undefined;
  return <SettingsPage title="Голос и ассистент" group>
    <Section>
      <NavRow first icon="volume" title="Озвучивание и распознавание" line={speech} onPress={() => nav.push(<SpeechScreen/>)}/>
      {withServer ? <NavRow icon="waveform" title="Свои голоса" line={clones.error && !clones.data ? UNREADABLE : clonesLine(clones.data ? clones.data.length : null) ?? '…'} onPress={() => nav.push(<ClonesScreen/>)}/> : null}
      {withServer ? <NavRow icon="bookmark" title="Словарь" line={words.error && !words.data ? UNREADABLE : wordsLine(userWords) ?? (words.data ? 'Пока пусто' : '…')} onPress={() => nav.push(<VocabularyScreen/>)}/> : null}
      <NavRow icon="zap" title="«Окей, Гора»" line={wakeShown.text} tone={wakeShown.tone} onPress={() => nav.push(<WakeScreen/>)}/>
      {hasRole ? <NavRowAssistant held={!!role?.held} known={role !== null} asking={asking} onPress={() => role?.held ? void assistant.open() : void makeAssistant()}/> : null}
    </Section>
    <Section note="Местоположение уходит только вместе с вашим сообщением ассистенту, для погоды и местного времени, и не сохраняется в памяти. Удерживайте кнопку «Домой» или проведите из угла экрана (способ зависит от телефона): Gora откроется поверх любого приложения и сможет увидеть экран, если вы попросите.">
      <SwitchRow first icon="globe" title="Передавать местоположение ассистенту" value={!!place && place.location === 'granted' && place.share} disabled={!place} onChange={on => void toggleLocation(on)}/>
    </Section>
  </SettingsPage>;
}

function NavRowAssistant({held, known, asking, onPress}: {held: boolean; known: boolean; asking: boolean; onPress: () => void}) {
  return <NavRow icon="layers" title="Ассистент поверх приложений" line={!known ? '…' : held ? 'Gora — ассистент телефона' : 'Не назначен'} leading={asking ? <Spinner/> : undefined} disabled={asking} onPress={onPress}/>;
}
