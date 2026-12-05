import React, {useEffect, useRef, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {registerBack} from '../../../gora/back';
import {write} from '../../../gora/settings/access';
import {CLONE_LIMIT, CLONE_MAX, CLONE_MIN, CLONE_SAMPLE, cloneCreateError, cloneVoiceId, recordHint, timerText, PREPARING} from '../../../gora/settings/voice-page';
import {CLONE_ISSUE, clones, tts, type CloneCheck, type VoiceClone} from '../../../gora/voice';
import {errorCode, errorText, rpcPath} from '../../../native';
import {useResource} from '../../../api';
import {useNav, useScreenActive} from '../../../nav';
import {palette} from '../../../theme';
import {Button, Icon, ProgressBar, TextField, useToast} from '../../../ui';
import {ensureMicrophone} from '../../voice/useVoiceCapture';
import {NEEDS_LINK, Section, SettingsPage, SwitchRow, useGuard, useLink} from '../kit';
import {Spinner} from '../spinner';
import {PopCheck} from '../parts';
import {ProblemLine} from './parts';

type Step = {kind: 'idle'} | {kind: 'recording'; seconds: number; level: number} | {kind: 'checking'; path: string} | {kind: 'offline'; path: string}
  | {kind: 'checked'; path: string; check: CloneCheck} | {kind: 'creating'; path: string} | {kind: 'created'; clone: VoiceClone};

/**
 * C40 «Записать голос»: read the text aloud for 10–30 s (or pick a file) → the server's check → name and consent → the voice is created.
 * Back while recording stops the recording and keeps nothing. Without a link the recording works; the check and the creation wait.
 */
export function CloneRecordScreen() {
  const nav = useNav(), toast = useToast(), link = useLink(), active = useScreenActive();
  const guard = useGuard(write('settings'), 'Записать голос', 'settings');
  const list = useResource<unknown[]>(rpcPath('voice.clones.list', {}), {active: active && !guard});
  const [step, setStep] = useState<Step>({kind: 'idle'}), [name, setName] = useState('Мой голос'), [consent, setConsent] = useState(false), [preparing, setPreparing] = useState(false);
  const recording = useRef(false);
  const full = (list.data?.length ?? 0) >= CLONE_LIMIT;

  const finish = async () => {
    if (!recording.current) return;
    recording.current = false;
    try {const result = await clones.stop(); await check(result.path);} catch {setStep({kind: 'idle'}); toast.show('Запись не сохранилась', 'error');}
  };
  const abort = () => {if (recording.current) {recording.current = false; void clones.stop().catch(() => {}); setStep({kind: 'idle'}); return true;} return false;};
  useEffect(() => clones.onRecord(event => {
    if (!recording.current || event.done) return;
    setStep({kind: 'recording', seconds: event.seconds, level: event.level ?? 0});
    if (event.seconds >= CLONE_MAX) void finish();
  }), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => {if (recording.current) {recording.current = false; void clones.stop().catch(() => {});}}, []);
  // System Back stops a recording first (and keeps nothing); the next Back leaves the page.
  const isRecording = step.kind === 'recording';
  useEffect(() => isRecording ? registerBack('segment', () => abort()) : undefined, [isRecording]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!preparing) return;
    const stopAt = setTimeout(() => setPreparing(false), 30_000);
    const off = tts.onEvent(event => {if (event.state !== 'idle') setPreparing(false);});
    return () => {clearTimeout(stopAt); off();};
  }, [preparing]);

  const start = async () => {
    if (!(await ensureMicrophone(true))) {toast.show('Нужен доступ к микрофону. Разрешите его в настройках Android', 'error'); return;}
    try {await clones.record(); recording.current = true; setStep({kind: 'recording', seconds: 0, level: 0});}
    catch (failure) {toast.show(errorCode(failure) === 'MIC_BUSY' ? 'Микрофон занят другим приложением' : 'Не удалось начать запись', 'error');}
  };
  async function check(path: string) {
    setStep({kind: 'checking', path});
    try {setStep({kind: 'checked', path, check: await clones.check(path)});}
    catch (failure) {
      const code = errorCode(failure);
      if (code === 'TOO_LARGE') {setStep({kind: 'idle'}); toast.show('Файл слишком большой', 'error');}
      else setStep({kind: 'offline', path});
    }
  }
  const pickFile = async () => {try {const path = await clones.pick(); if (path) await check(path);} catch {toast.show('Не удалось открыть файл', 'error');}};
  const create = async (path: string, checked?: CloneCheck) => {
    setStep({kind: 'creating', path});
    try {const clone = await clones.create(path, name.trim() || 'Мой голос'); setStep({kind: 'created', clone}); setConsent(false); void list.reload();}
    catch (failure) {setStep({kind: 'checked', path, check: checked ?? {durationSec: 0, quality: {ok: true, issues: []}}}); toast.show(cloneCreateError(errorCode(failure)), 'error');}
  };
  const listen = (clone: VoiceClone) => {setPreparing(true); void tts.preview(cloneVoiceId(clone)).catch(failure => {setPreparing(false); toast.show(errorText(failure), 'error');});};
  const makeAssistant = async (clone: VoiceClone) => {await tts.setSettings({engine: 'server', serverVoiceId: cloneVoiceId(clone)}); toast.show(`Gora говорит голосом «${clone.name}»`, 'success');};
  if (guard) return guard;

  const live = step.kind === 'recording' ? step : null, seconds = live?.seconds ?? 0;
  return <SettingsPage title="Записать голос" back={() => {if (!abort()) nav.pop();}}>
    <View style={st.body}>
      {step.kind === 'created' ? <>
        <PopCheck text="Голос готов"/>
        <Button title={preparing ? PREPARING : 'Прослушать'} icon="play" variant="secondary" size="lg" loading={preparing} onPress={() => listen(step.clone)}/>
        <Button title="Сделать голосом ассистента" icon="check" size="lg" onPress={() => void makeAssistant(step.clone)}/>
        <Button title="Готово" variant="secondary" size="lg" onPress={nav.pop}/>
      </> : <>
        <Text style={st.sample} accessibilityLabel={`Текст для чтения. ${CLONE_SAMPLE}`}>{CLONE_SAMPLE}</Text>
        {step.kind === 'idle' || step.kind === 'recording' ? <>
          <View style={st.recorder}>
            <Pressable accessibilityRole="button" accessibilityLabel={live ? 'Остановить запись' : 'Начать запись'} accessibilityState={{disabled: (!live && full) || (!!live && seconds < CLONE_MIN)}} disabled={(!live && full) || (!!live && seconds < CLONE_MIN)}
              onPress={() => live ? void finish() : void start()} style={({pressed}) => [st.rec, live && st.recLive, !live && full && {opacity: .4}, pressed && {opacity: .8}]}>
              <Icon name={live ? 'pause' : 'mic'} size={30} color="#FFFFFF" strokeWidth={2}/>
            </Pressable>
            <Text style={st.timer} accessibilityLiveRegion="polite">{timerText(seconds)} из {timerText(CLONE_MAX)}</Text>
            {live ? <>
              <View style={st.meter}><View style={[st.meterFill, {width: `${Math.round(Math.min(1, live.level * 1.6) * 100)}%`}]}/></View>
              <ProgressBar value={Math.min(100, seconds / CLONE_MAX * 100)} color={seconds >= CLONE_MIN ? palette.success : palette.accent}/>
              <Text style={st.hint}>{recordHint(seconds)}</Text>
            </> : null}
          </View>
          {!live ? <Button title="Выбрать файл вместо записи" variant="ghost" icon="folder" disabled={full} onPress={() => void pickFile()}/> : null}
          {full && !live ? <ProblemLine tone="warning" text={`Уже ${CLONE_LIMIT} голосов: удалите один, чтобы записать новый.`}/> : null}
        </> : null}
        {step.kind === 'checking' ? <View style={st.status}><Spinner/><Text style={st.statusText}>Проверяем запись…</Text></View> : null}
        {step.kind === 'creating' ? <View style={st.status}><Spinner/><Text style={st.statusText}>Создаём голос…</Text></View> : null}
        {step.kind === 'offline' ? <View style={st.gap}>
          <Text style={st.statusText}>{NEEDS_LINK}</Text>
          <Text style={st.hint}>Запись сохранена на телефоне. Проверим её, когда появится связь.</Text>
          <Button title="Проверить запись" variant="secondary" size="lg" disabled={link.offline} onPress={() => void check(step.path)}/>
          <Button title="Записать заново" variant="ghost" onPress={() => setStep({kind: 'idle'})}/>
        </View> : null}
        {step.kind === 'checked' ? <View style={st.gap}>
          <Text style={st.statusText}>{step.check.quality.ok ? 'Запись подходит' : 'Запись не подходит'}</Text>
          {step.check.quality.issues.map(issue => <ProblemLine key={issue} tone="warning" text={CLONE_ISSUE[issue] ?? issue}/>)}
          {step.check.quality.ok ? <>
            <TextField label="Название" value={name} onChangeText={setName} maxLength={40} placeholder="Мой голос"/>
            <Section><View style={st.bleed}><SwitchRow first title="Это мой голос, или у меня есть разрешение его использовать" value={consent} onChange={setConsent}/></View></Section>
            <Button title="Создать голос" icon="check" size="lg" disabled={!consent || full || link.offline} onPress={() => void create(step.path, step.check)}/>
            {link.offline ? <Text style={st.hint}>{NEEDS_LINK}</Text> : null}
          </> : null}
          <Button title="Перезаписать" variant="secondary" size="lg" onPress={() => setStep({kind: 'idle'})}/>
        </View> : null}
      </>}
      <Text style={st.foot}>Запись хранится на вашем сервере Gora и используется только для синтеза этого голоса. Удалённый голос стирается вместе с записью.</Text>
    </View>
  </SettingsPage>;
}
const st = StyleSheet.create({
  body: {paddingHorizontal: 16, paddingTop: 8, gap: 16},
  sample: {fontSize: 17, lineHeight: 26, color: palette.ink},
  recorder: {alignItems: 'center', gap: 12, alignSelf: 'stretch'},
  rec: {width: 72, height: 72, borderRadius: 36, backgroundColor: palette.accent, alignItems: 'center', justifyContent: 'center'},
  recLive: {backgroundColor: palette.danger},
  timer: {fontSize: 17, color: palette.ink, fontVariant: ['tabular-nums']},
  meter: {height: 6, alignSelf: 'stretch', borderRadius: 3, backgroundColor: palette.sunken, overflow: 'hidden'},
  meterFill: {height: 6, borderRadius: 3, backgroundColor: palette.accent},
  hint: {fontSize: 13.5, lineHeight: 19, color: palette.muted, textAlign: 'center'},
  status: {flexDirection: 'row', alignItems: 'center', gap: 12, justifyContent: 'center', paddingVertical: 8},
  statusText: {fontSize: 17, lineHeight: 24, fontWeight: '600', color: palette.ink},
  gap: {gap: 12},
  bleed: {marginHorizontal: -16},
  foot: {fontSize: 13, lineHeight: 18, color: palette.muted, paddingTop: 8, paddingBottom: 32},
});
