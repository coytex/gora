import React, {useCallback, useEffect, useState} from 'react';
import {StyleSheet, View} from 'react-native';
import {DEFAULT_PHRASE, MODEL_ERRORS, SENSITIVITY, phraseProblem, selfTestText, sensitivityOf, wakeLine} from '../../../gora/settings/voice-page';
import {wake, type WakeSettings, type WakeStatus} from '../../../gora/voice';
import {errorText} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {StateView, TextField, useToast} from '../../../ui';
import {ensureMicrophone} from '../../voice/useVoiceCapture';
import {ActionRow, NavRow, Note, Section, SettingsPage, SwitchRow} from '../kit';
import {Choice, ProblemLine} from './parts';
import {SpeechScreen} from './SpeechScreen';

/** C42 «Окей, Гора»: the wake phrase, how readily it answers, when it listens. Everything is on the phone; the sound never leaves it. */
export function WakeScreen() {
  const nav = useNav(), active = useScreenActive(), toast = useToast();
  const [status, setStatus] = useState<WakeStatus | null>(null), [failed, setFailed] = useState(false), [phrase, setPhrase] = useState(''), [phraseError, setPhraseError] = useState('');
  const [test, setTest] = useState<{running: boolean; text: string | null; ok: boolean}>({running: false, text: null, ok: false});
  const read = useCallback(async () => {
    try {const next = await wake.status(); setStatus(next); setFailed(false); setPhrase(current => current || next.phrase);}
    catch {setFailed(true);}
  }, []);
  useEffect(() => {if (active) void read();}, [active, read]);
  useEffect(() => wake.onStatus(setStatus), []);

  const patch = async (next: Partial<WakeSettings>) => {
    const before = status;
    setStatus(current => current ? {...current, ...next} : current);
    try {
      const result = await wake.setSettings(next); setStatus(result);
      if (next.enabled && !result.enabled) {setStatus(before ? {...before, enabled: false} : result); toast.show('Нужен доступ к микрофону. Разрешите его в настройках Android', 'error');}
    } catch (failure) {setStatus(before); toast.show(errorText(failure), 'error');}
  };
  const runTest = async () => {
    setTest({running: true, text: 'Проверяем…', ok: false});
    try {const result = selfTestText(await wake.selfTest()); setTest({running: false, text: result.text, ok: result.ok});}
    catch {setTest({running: false, text: 'Проверка не удалась, попробуйте ещё раз', ok: false});}
  };
  const commitPhrase = async () => {
    const next = phrase.trim();
    if (!status || next === status.phrase) {setPhraseError(''); return;}
    const problem = phraseProblem(next);
    if (problem) {setPhraseError(problem); return;}
    setPhraseError('');
    await patch({phrase: next});
    if (status.model === 'ready') void runTest();
  };
  const allow = async () => {if (await ensureMicrophone(true)) await patch({enabled: true}); else toast.show('Нужен доступ к микрофону. Разрешите его в настройках Android', 'error');};

  if (!wake.available()) return <SettingsPage title="«Окей, Гора»"><StateView icon="zap" title="Фраза активации недоступна" detail="Эта сборка приложения не умеет слушать фразу."/></SettingsPage>;
  const line = wakeLine(status), problem = status?.error ? MODEL_ERRORS[status.error] ?? 'Не удалось подготовить распознавание' : null;
  return <SettingsPage title="«Окей, Гора»">
    <Section>
      <SwitchRow first title="Реагировать на фразу" line={failed ? 'Не удалось прочитать' : line.text} value={!!status?.enabled} disabled={!status} onChange={on => void patch({enabled: on})}/>
      {line.action === 'permission' ? <ActionRow title="Разрешить" onPress={() => void allow()}/> : null}
      {problem ? <ProblemLine text={problem}/> : null}
    </Section>
    <Section>
      <View style={st.field}>
        <TextField label="Фраза" value={phrase} onChangeText={value => {setPhrase(value); setPhraseError('');}} onBlur={() => void commitPhrase()} onSubmitEditing={() => void commitPhrase()}
          placeholder={DEFAULT_PHRASE} autoCorrect={false} maxLength={40} returnKeyType="done" error={phraseError || undefined}/>
        {test.text && !phraseError ? test.ok || test.running ? <View style={st.result}><Note text={test.text}/></View> : <ProblemLine tone="warning" text={test.text}/> : null}
      </View>
    </Section>
    <Section title="Чувствительность" note="Выше: отзывается охотнее, но чаще срабатывает зря.">
      <Choice label="Чувствительность" value={status ? sensitivityOf(status.sensitivity).label : 'Средняя'} onChange={label => {const found = SENSITIVITY.find(item => item.label === label); if (found) void patch({sensitivity: found.value});}} options={SENSITIVITY.map(item => ({value: item.label, label: item.label}))}/>
    </Section>
    <Section>
      <SwitchRow first title="Только при зарядке" value={!!status?.onlyCharging} disabled={!status} onChange={on => void patch({onlyCharging: on})}/>
      <SwitchRow title="Работать на заблокированном экране" line="Фраза слышна при заблокированном экране; что ассистент может без разблокировки, настраивается в «Безопасности»" value={!!status && !status.onlyUnlocked} disabled={!status} onChange={on => void patch({onlyUnlocked: !on})}/>
    </Section>
    <Section>
      <ActionRow first title="Проверить фразу" line={test.text ?? undefined} disabled={test.running || status?.model !== 'ready'} onPress={() => void runTest()}/>
      {status && status.model !== 'ready' ? <NavRow tone="warning" icon="download" title="Нужна офлайн-модель распознавания" onPress={() => nav.push(<SpeechScreen/>)}/> : null}
    </Section>
    <Note text="Фраза распознаётся на телефоне, звук никуда не отправляется. Пока функция включена, в шторке виден значок микрофона."/>
  </SettingsPage>;
}
const st = StyleSheet.create({field: {paddingHorizontal: 16, paddingTop: 8, gap: 6}, result: {marginHorizontal: -16}});
