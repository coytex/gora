import React, {useCallback, useEffect, useRef, useState} from 'react';
import {player} from '../../gora/player';
import {AccessibilityInfo, Animated, BackHandler, Linking, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import type {ChatView} from '../../gora/contracts';
import {assistant, type VoiceEvent} from '../../gora/assistant';
import {isRunning} from '../../gora/chat';
import {NONVERBAL, speakable, splitVoiceReply, useSpokenAnswer, type SpokenAnswer} from '../../gora/speech';
import {ENGLISH_VOICE, explainWord, overallLabel, parsePronunciation, repeatPhrase, scoreTone, type PronResult, type WordScore} from '../../gora/pronunciation';
import {AiMarkdown} from '../../components/AiMarkdown';
import {audioRoute, nextRoute, practice, routeLabel, tts, voiceTurn, type AudioRoute} from '../../gora/voice';
import {useDeviceAccess} from '../../gora/device-access';
import {NoAccess} from '../../components/NoAccess';
import {call} from '../../native';
import {lateResult, lessonOpenIn, lessonSummary, messageTextOf, parseAttempt, planProgress, stripLessonTags, voiceSegments, type LessonState} from '../../gora/lesson';
import {Native} from '../../native';
import {palette} from '../../theme';
import {Button, Chip, ChipRow, Icon, Notice, Sheet, TextField, type IconName} from '../../ui';
import {GoraOrb, type OrbMode} from '../../assistant/GoraOrb';
import {CorrectionChips} from './CorrectionChips';
import {VOICE_HINTS, ensureMicrophone, tooShort} from './useVoiceCapture';
import {amount, spring} from '../../motion';

/**
 * 2.0.0-beta.13 «Режим разговора»: a full-screen voice loop over any chat. The microphone stays open in duplex mode:
 * listen → `final` → the text goes through the chat (`send`) with the answer armed for speech → the answer is spoken sentence
 * by sentence → the next utterance. Talking over the answer (`bargeIn`) stops the speech; the same utterance is then sent.
 * Mute pauses the loop, the big button is hold-to-talk (works while muted too), «Завершить» closes. Every turn lives in the
 * chat's history because it goes through the chat itself.
 */
type Props = {
  view: ChatView | null;
  /** Sends a user turn through this conversation; resolves false when it was not accepted. */
  send: (text: string) => Promise<boolean>;
  onClose: () => void;
  /** The parent's spoken-answer hook when it already speaks this `view` (the overlay); otherwise voice mode speaks itself. */
  spoken?: SpokenAnswer;
  /** 2.0.0-beta.27: this view is the English lesson sub-chat — the pinned target card, plan strip, scored attempts, a summary at the end. */
  lesson?: {subChatId: string; language?: string; name?: string};
  /** Outside a lesson: EN (or the assistant's `english_lesson` tool) opens the lesson chat instead of practising in this one. */
  onLesson?: (subChatId?: string, language?: string) => void;
};
type VoiceState = 'idle' | 'listening' | 'speech' | 'processing';
const FATAL = new Set(['MIC_PERMISSION_DENIED', 'SPEECH_UNAVAILABLE']);
/** Marks turns as spoken-style (deviceContext.voiceMode) while voice mode is on. */
const setVoiceMode = (on: boolean) => voiceTurn.setMode(on).catch(() => {});
const ERROR_TEXT: Record<string, string> = {...VOICE_HINTS, MIC_PERMISSION_DENIED: 'Разрешите микрофон', SPEECH_UNAVAILABLE: 'Распознавание речи недоступно на этом телефоне. Можно писать текстом.', OFFLINE: 'Нет связи. Можно писать текстом.', SEND_FAILED: 'Не удалось отправить — попробуйте ещё раз.', REPEATED: 'Не расслышал несколько раз подряд. Проверьте микрофон и попробуйте ещё раз.'};

/** D44: a phone whose role has no `chats` cannot talk: the page is NoAccess, never an open microphone. */
export function VoiceMode(props: Props) {
  const access = useDeviceAccess();
  if (!access.canRead('chats')) return <View style={s.root}><NoAccess area="chats" section="Чаты" onBack={props.onClose} onRecheck={access.recheck}/></View>;
  return <VoiceModeBody {...props}/>;
}

function VoiceModeBody({view, send, onClose, spoken: external, lesson, onLesson}: Props) {
  const own = useSpokenAnswer(view, !external);
  const spoken = external ?? own;
  const running = isRunning(view);
  const [voice, setVoice] = useState<VoiceState>('idle'), [level, setLevel] = useState(0), [heard, setHeard] = useState(''), [sent, setSent] = useState('');
  const [holding, setHolding] = useState(false), [sending, setSending] = useState(false), [engine, setEngine] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null), [edit, setEdit] = useState<string | null>(null);
  // 2.0.0-beta.23: voice mode takes the speaker — Gora's music pauses and comes back when voice mode closes.
  useEffect(() => {void player.voice(true); return () => {void player.voice(false);};}, []);
  // 2.0.0-beta.25 «Произношение / English»: English recognition with phone-level scoring; the assistant's phrase to repeat is the target.
  const [practiceOn, setPracticeOn] = useState(lesson ? true : onLesson ? false : practiceRemembered), [score, setScore] = useState<PronResult | null>(null), [explain, setExplain] = useState<WordScore | null>(null);
  // Lesson attempts by their bubble text (`messageText`): the scored utterance shows its colours and score in the bubble.
  const [attempts, setAttempts] = useState<Record<string, PronResult>>({}), [scores, setScores] = useState<number[]>([]);
  // 2.0.0-beta.34 (lesson-async): in a lesson the text comes first (~2.4 s) with `pending: true`; the score follows via
  // `voice.pronunciationResult` (long-poll). The bubble keeps the first text (that's what was sent); the card shows «оцениваю…».
  const [scoring, setScoring] = useState(false);
  const applyResult = useCallback((value: unknown, bubbleText: string | null) => {
    const attempt = parseAttempt(value), result = parsePronunciation(value);
    if (attempt?.kind === 'conversation') return;   // questions and Russian are never scored
    setScore(result);
    if (bubbleText && result?.overall) {const scored = result; setAttempts(current => ({...current, [attemptKey(bubbleText)]: scored})); setScores(current => [...current, scored.overall!.score]);}
  }, []);
  useEffect(() => practice.onResult(value => {
    if (!lesson) {setScore(parsePronunciation(value)); return;}
    const text = messageTextOf(value), pending = (value as {pending?: unknown} | null)?.pending === true;
    const id = (value as {pronunciationId?: unknown} | null)?.pronunciationId;
    if (!pending || typeof id !== 'string') {practice.mark('score-with-text'); applyResult(value, text); return;}
    setScoring(true);
    void (async () => {
      try {
        for (let round = 0; round < 3 && alive.current; round++) {
          const late = await call<{pending?: boolean; pronunciation?: Record<string, unknown> | null} | null>('voice.pronunciationResult', {id, waitMs: 8000});
          if (!late) return;                       // unknown / expired: no score this time
          if (late.pending !== true) {practice.mark('score-arrived'); applyResult(lateResult(late), text); return;}
        }
      } catch {/* an older server or a dropped tunnel: the turn goes on without a score */}
      finally {if (alive.current) setScoring(false);}
    })();
  }), [lesson, applyResult]);
  const alive = useRef(true), holdRef = useRef(false), pausedRef = useRef(false), failures = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null), stopSpeech = useRef(spoken.stop), arm = useRef(spoken.arm), sendRef = useRef(send), closeRef = useRef(onClose);
  stopSpeech.current = spoken.stop; arm.current = spoken.arm; sendRef.current = send; closeRef.current = onClose;
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const lessonRef = useRef<{attempts: number} | null>(null), summaryShown = useRef(false);

  const clearTimer = () => {if (timer.current) {clearTimeout(timer.current); timer.current = null;}};
  const listen = useCallback(async (mode: 'auto' | 'hold' = 'auto') => {
    clearTimer();
    if (!alive.current) return;
    if (!(await ensureMicrophone(true))) {setError('MIC_PERMISSION_DENIED'); return;}
    if (!alive.current) return;
    setError(null); setVoice('listening'); setHeard('');
    void assistant.listen('ru-RU', {mode, duplex: true});
  }, []);
  /** The loop continues after a pause — unless muted, holding, editing or closed. */
  const again = useCallback((delay: number) => {
    clearTimer();
    timer.current = setTimeout(() => {timer.current = null; if (alive.current && !holdRef.current && !pausedRef.current) void listen('auto');}, delay);
  }, [listen]);
  const submit = useCallback(async (text: string) => {
    setSent(text); setSending(true); setError(null);
    arm.current(); void voiceTurn.mark(true);
    const ok = await sendRef.current(text).catch(() => false);
    setSending(false);
    if (!ok) {void voiceTurn.mark(false); setError('SEND_FAILED');}
  }, []);

  useEffect(() => assistant.onVoice((event: VoiceEvent) => {
    if (!alive.current) return;
    switch (event.state) {
      case 'level': setLevel(event.level); return;
      case 'listening': setVoice('listening'); return;
      case 'speech': setVoice('speech'); return;
      case 'partial': setHeard(event.text); setVoice('speech'); return;
      case 'processing': setVoice('processing'); return;
      case 'bargeIn': stopSpeech.current(); return;
      case 'final': {
        const text = event.text.trim();
        setVoice('idle'); setHeard(''); setLevel(0); failures.current = 0;
        if (event.engine) setEngine(event.engine);
        if (tooShort(text)) {again(250); return;}
        void submit(text);
        again(120); // duplex: the microphone is open while the answer is spoken, so the user can talk over it
        return;
      }
      case 'end': setVoice('idle'); setHeard(''); setLevel(0); again(300); return;
      case 'error': {
        setVoice('idle'); setHeard(''); setLevel(0);
        if (FATAL.has(event.text)) {setError(event.text); return;}
        if (++failures.current >= 3) {failures.current = 0; setError('REPEATED'); return;}
        again(600);
        return;
      }
    }
  }), [again, submit]);

  // Start listening at once; everything stops with the screen. Turns sent meanwhile are marked spoken-style on the server.
  useEffect(() => {
    alive.current = true;
    void setVoiceMode(true); void listen('auto');
    // The native mark expires after 15 min (a crashed screen never leaks it): refresh it while the screen is open.
    const refresh = setInterval(() => void setVoiceMode(true), 5 * 60_000);
    return () => {alive.current = false; clearTimer(); clearInterval(refresh); void setVoiceMode(false); void assistant.stopListening(); void tts.stop();};
  }, [listen]);
  const close = useCallback(() => {
    if (!alive.current) return;
    if (lessonRef.current && !summaryShown.current && lessonRef.current.attempts > 0) {summaryShown.current = true; setSummary(true); return;}
    alive.current = false; clearTimer();
    void assistant.stopListening(); stopSpeech.current(); void tts.stop();
    closeRef.current();
  }, []);
  useEffect(() => {const sub = BackHandler.addEventListener('hardwareBackPress', () => {close(); return true;}); return () => sub.remove();}, [close]);

  const holdStart = () => {
    holdRef.current = true; setHolding(true); setError(null); Native.haptic('longPress');
    stopSpeech.current(); clearTimer();
    void assistant.stopListening().finally(() => {if (alive.current && holdRef.current) void listen('hold');});
  };
  const holdEnd = () => {
    if (!holdRef.current) return;
    holdRef.current = false; setHolding(false); setVoice('processing');
    void assistant.finishListening();
  };
  const interrupt = () => {Native.haptic('confirm'); stopSpeech.current();};
  // «Повторить» repeats what failed: a phrase that was not delivered is sent again, anything else opens the microphone.
  const retry = () => {const unsent = error === 'SEND_FAILED' ? sent : ''; setError(null); failures.current = 0; if (unsent) {stopSpeech.current(); void submit(unsent);} else void listen('auto');};
  const openEdit = () => {if (!sent) return; pausedRef.current = true; clearTimer(); void assistant.stopListening(); setVoice('idle'); setHeard(''); setEdit(sent);};
  const closeEdit = (resend?: string) => {
    pausedRef.current = false; setEdit(null);
    if (resend && resend.trim() && resend.trim() !== sent) void submit(resend.trim());
    again(200);
  };

  // 2.0.0-beta.26 layout: a fixed top bar, the transcript of this voice session (most of the height), a context tray and a fixed dock.
  const thinking = sending || running || !!view?.pending || !!view?.pendingMessage;
  const stream = running ? view?.streamText ?? '' : '';
  const history = view?.history ?? [];
  const startAt = useRef<number | null>(null);
  if (startAt.current === null && view) startAt.current = history.length;
  const session = history.slice(startAt.current ?? history.length);
  const last = history.filter(message => message.role !== 'user').slice(-1)[0]?.text ?? '';
  // The lesson's state (plan, the phrase to repeat) after each answer; the transcribe call finds the target itself.
  const [state, setState] = useState<LessonState | null>(null);
  const answers = history.filter(message => message.role !== 'user').length;
  useEffect(() => {
    if (!lesson || running) return;
    call<LessonState>('englishLesson.state', {subChatId: lesson.subChatId}).then(next => {if (alive.current && next) setState(next);}).catch(() => {});
  }, [lesson, answers, running]);
  const target = lesson ? state?.target ?? repeatPhrase(last) : practiceOn ? repeatPhrase(last) : null;
  useEffect(() => {
    if (lesson) return;
    practiceRemembered = practiceOn;
    void practice.set(practiceOn, target, 'en-us');
  }, [practiceOn, target, lesson]);
  useEffect(() => {
    if (lesson) void practice.lesson(lesson.subChatId, lesson.language ?? null);
    return () => {void practice.lesson(null); void practice.set(false, null);};
  }, [lesson]);
  // «Новая фраза»: the target changed since the last attempt.
  const [fresh, setFresh] = useState(false), lastTarget = useRef<string | null>(null);
  useEffect(() => {if (target && lastTarget.current && target !== lastTarget.current) setFresh(true); lastTarget.current = target;}, [target]);
  useEffect(() => {setFresh(false);}, [scores.length]);
  // The assistant opened a lesson from this conversation (`english_lesson` tool): switch to it.
  const opened = useRef(false);
  const lastDetails = history.filter(message => message.role !== 'user').slice(-1)[0];
  useEffect(() => {
    if (lesson || !onLesson || opened.current || !lastDetails || (startAt.current ?? 0) > history.indexOf(lastDetails)) return;
    const open = lessonOpenIn(lastDetails.details);
    if (open) {opened.current = true; onLesson(open.subChatId, open.language);}
  }, [lastDetails, lesson, onLesson]); // eslint-disable-line react-hooks/exhaustive-deps
  const [summary, setSummary] = useState(false);
  const again2 = () => {setScore(null); setError(null); stopSpeech.current(); clearTimer(); void assistant.stopListening().finally(() => {if (alive.current) void listen('auto');});};

  // Turns: this session's history, then the sent turn not yet in history, the live answer and the live words being spoken.
  const turns: Turn[] = session.map(message => ({id: message.id, role: message.role === 'user' ? 'user' : 'assistant', text: message.text}));
  if (sent && !session.some(message => message.role === 'user' && message.text.trim() === sent.trim())) turns.push({id: 'sent', role: 'user', text: sent, failed: error === 'SEND_FAILED'});
  if (stream) turns.push({id: 'stream', role: 'assistant', text: stream, live: true});
  else if (thinking) turns.push({id: 'thinking', role: 'assistant', text: '', live: true});
  if (heard) turns.push({id: 'heard', role: 'user', text: heard, live: true});
  const lastAssistant = [...turns].reverse().find(turn => turn.role === 'assistant')?.id;
  lessonRef.current = lesson ? {attempts: scores.length} : null;
  const progress = lesson ? planProgress(state?.session?.plan) : null;

  // Auto-scroll that pauses when the owner scrolls up; «↓ к последнему» brings it back.
  const [follow, setFollow] = useState(true);
  const content = turns.map(turn => turn.text.length).join(',');
  useEffect(() => {if (follow) requestAnimationFrame(() => scroll.current?.scrollToEnd({animated: true}));}, [content, follow]);

  const speaking = spoken.speaking && voice !== 'speech';
  const orb: OrbMode = holding || voice === 'speech' ? 'listen' : speaking ? 'speak' : voice === 'processing' || (thinking && !stream) ? 'think' : voice === 'listening' ? 'listen' : 'idle';
  const status = error ? 'Не получилось' : holding ? 'Говорите…' : voice === 'processing' ? 'Распознаю…' : voice === 'speech' ? 'Слушаю…' : speaking && spoken.preparing ? 'Готовлю голос…' : speaking ? 'Говорю…'
    : thinking && !stream ? 'Думаю…' : thinking ? (spoken.available ? 'Говорю…' : 'Отвечаю…') : voice === 'listening' ? 'Слушаю…' : 'Готов';
  const empty = !turns.length;
  // Under the status: the profile's title («Урок: Английский · B1»), or «Распознаёт телефон» while the phone's own recogniser works. Nothing else.
  const meta = lesson ? [lesson.name ? `Урок: ${lesson.name}` : 'Урок языка', state?.level?.label].filter(Boolean).join(' · ') : engine === 'system' ? 'Распознаёт телефон' : null;
  const [typing, setTyping] = useState(false), [draft, setDraft] = useState(''), [trayOpen, setTrayOpen] = useState(false);
  const [route, setRoute] = useState<AudioRoute>('speaker');
  useEffect(() => {
    if (!audioRoute.available()) return;
    let on = true; const read = () => void audioRoute.get().then(value => {if (on) setRoute(value);});
    read(); const timer = setInterval(read, 4000);
    return () => {on = false; clearInterval(timer);};
  }, []);
  const switchRoute = () => {const next = nextRoute(route); if (!next) return; Native.haptic('toggle'); setRoute(next); void audioRoute.set(next).then(setRoute);};
  const sendTyped = () => {const text = draft.trim(); if (!text) return; setDraft(''); setTyping(false); stopSpeech.current(); void submit(text);};

  return <View style={s.root}>
    {/* Fixed top bar: the orb shrinks into it once the conversation has turns. */}
    <View style={s.bar}>
      {!empty ? <GoraOrb mode={orb} level={orb === 'speak' ? spoken.level : level} size={30}/> : null}
      <View style={s.barText}>
        <Text style={s.status} numberOfLines={2} accessibilityLiveRegion="polite" accessibilityRole="header">{status}</Text>
        {meta ? <Text style={s.barMeta} numberOfLines={1}>{meta}</Text> : null}
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Завершить разговор" hitSlop={4} onPress={close} style={s.barClose}><Icon name="close" size={20} color={palette.ink}/></Pressable>
    </View>

    {progress && progress.total ? <PlanStrip plan={state!.session!.plan} index={progress.index}/>
      : lesson && state ? <View style={s.plan}><Text style={s.planText}>{state.level ? `Уровень: ${state.level.label}` : 'Проверка уровня — повторите пару фраз, и Gora составит план'}</Text></View> : null}

    {empty ? <Pressable accessibilityRole="button" accessibilityLabel={speaking ? 'Перебить' : 'Шар Gora'} disabled={!speaking} onPress={interrupt} style={s.stage}>
      <GoraOrb mode={orb} level={orb === 'speak' ? spoken.level : level} size={120}/>
      <Text style={s.hintText}>{error === 'MIC_PERMISSION_DENIED' || error === 'SPEECH_UNAVAILABLE' ? 'Нажмите и удерживайте кнопку внизу, чтобы сказать' : lesson ? 'Скажите «начнём» или задайте вопрос — по-русски или на языке урока.' : 'Говорите — я слушаю.'}</Text>
    </Pressable> : <View style={s.transcriptBox}>
      <ScrollView ref={scroll} contentContainerStyle={s.transcript} showsVerticalScrollIndicator={false} scrollEventThrottle={64}
        onScroll={event => {const {contentOffset, contentSize, layoutMeasurement} = event.nativeEvent; const atEnd = contentOffset.y + layoutMeasurement.height >= contentSize.height - 48; if (atEnd !== follow) setFollow(atEnd);}}>
        {turns.map(turn => <TurnView key={turn.id} turn={turn} attempt={lesson && turn.role === 'user' && !turn.live ? attempts[attemptKey(turn.text)] : undefined} onWord={setExplain} lesson={!!lesson}
          current={turn.id === lastAssistant && speaking ? spoken.current : null} onEdit={turn.id === 'sent' || (turn.role === 'user' && !turn.live && turn.text === sent) ? openEdit : undefined}/>)}
      </ScrollView>
      {!follow ? <Pressable accessibilityRole="button" onPress={() => {setFollow(true); scroll.current?.scrollToEnd({animated: true});}} style={s.jump}><Icon name="arrow-down" size={14} color={palette.inverse}/><Text style={s.jumpText}>к последнему</Text></Pressable> : null}
    </View>}

    {error ? <ErrorLine code={error} onRetry={retry} onText={() => {setError(null); setTyping(true);}}/> : null}

    {/* Context tray: pinned above the dock, collapsible; it never pushes the transcript around. */}
    {lesson ? <TargetCard target={target} language={lesson.language ?? state?.language ?? 'en'} result={score} scoring={scoring} fresh={fresh} sound={progress?.current?.sound ?? null} onWord={setExplain} onRepeat={again2}
      onQa={() => void practice.qaFile().then(body => {const text = messageTextOf(JSON.parse(body)); if (text) void submit(text);}).catch(() => {})}/> : practice.available() ? <View style={s.tray}>
      <Pressable accessibilityRole="button" accessibilityState={{expanded: trayOpen}} accessibilityLabel="Произношение" onPress={() => setTrayOpen(open => !open)} style={s.trayHead}>
        <Text style={s.trayTitle} numberOfLines={2}>Произношение{practiceOn ? ' · Английский' : ''}{practiceOn && score?.overall ? ` · ${score.overall.score}` : ''}{practiceOn && target ? ` · «${target}»` : ''}</Text>
        <Icon name={trayOpen ? 'chevron-down' : 'chevron-right'} size={16} color={palette.muted}/>
      </Pressable>
      {trayOpen ? <>
        <ChipRow><Chip label="Английский" selected={practiceOn} onPress={() => {Native.haptic('toggle'); if (onLesson) {onLesson(); return;} setPracticeOn(true); setScore(null);}}/><Chip label="Русский" selected={!practiceOn} onPress={() => {Native.haptic('toggle'); setPracticeOn(false); setScore(null);}}/></ChipRow>
        {practiceOn ? <PracticeCard result={score} target={target} onWord={setExplain} onRepeat={again2}/> : <Text style={s.cardHint}>Включите «Английский»: Gora оценит каждое слово, которое вы скажете.</Text>}
      </> : null}
    </View> : null}

    {/* Fixed dock: mute · hold-to-talk · keyboard · stop. */}
    {typing ? <View style={s.typeRow}>
      <View style={{flex: 1}}><TextField value={draft} onChangeText={setDraft} placeholder="Напишите вместо голоса" autoFocus returnKeyType="send" onSubmitEditing={sendTyped} maxLength={4000}/></View>
      <Pressable accessibilityRole="button" accessibilityLabel="Отправить" disabled={!draft.trim()} onPress={sendTyped} style={[s.send, !draft.trim() && {opacity: .4}]}><Icon name="send" size={20} color={palette.inverse}/></Pressable>
    </View> : null}
    <View style={s.dock}>
      <Control icon="keyboard" caption="Текстом" label={typing ? 'Скрыть клавиатуру' : 'Написать текстом'} onPress={() => setTyping(value => !value)}/>
      <HoldButton holding={holding} onPressIn={holdStart} onPressOut={holdEnd}/>
      {audioRoute.available() ? <Control icon={route === 'headset' ? 'bluetooth' : route === 'earpiece' ? 'phone' : 'volume'} caption={routeLabel(route)} label={route === 'headset' ? 'Звук идёт в гарнитуру' : `Звук: ${routeLabel(route)}. Переключить`} disabled={route === 'headset'} onPress={switchRoute}/> : null}
      {speaking ? <Control icon="stop" caption="Стоп" label="Остановить ответ" onPress={interrupt}/> : null}
    </View>

    {lesson ? <Sheet visible={summary} onClose={() => setSummary(false)} title="Итог" footer={<>
      <Button title="Завершить" size="lg" onPress={() => {setSummary(false); close();}}/>
      <Button title="Продолжить" variant="secondary" onPress={() => setSummary(false)}/>
    </>}>
      {(() => {const sum = lessonSummary(scores, state?.session?.plan); const recent = state?.history?.slice(-1)[0]; return <View style={{gap: 12}}>
        <View style={s.sumRow}>
          <SumTile value={String(sum.attempts)} label={sum.attempts === 1 ? 'попытка' : sum.attempts < 5 ? 'попытки' : 'попыток'}/>
          <SumTile value={sum.average != null ? String(sum.average) : '—'} label="средняя оценка"/>
          <SumTile value={sum.best != null ? String(sum.best) : '—'} label="лучшая"/>
        </View>
        {sum.total ? <Text style={s.explainLine}>План: {sum.done} из {sum.total} {sum.total === 1 ? 'звука' : 'звуков'} пройдено{progress?.current ? ` · дальше «${progress.current.sound}»` : ''}</Text> : null}
        {recent?.improved ? <Text style={s.explainLine}>Лучше получается: {recent.improved}</Text> : null}
        {recent?.drill ? <Text style={s.explainLine}>Потренировать: {recent.drill}</Text> : null}
      </View>;})()}
    </Sheet> : null}
    <Sheet visible={!!explain} onClose={() => setExplain(null)} title={explain ? explainWord(explain, score?.errors ?? []).title : ''}>
      {explain ? (() => {const text = explainWord(explain, score?.errors ?? []); return <View style={{gap: 8}}>
        {text.lines.map((line, index) => <Text key={index} style={s.explainLine}>{line}</Text>)}
        {explain.expected || explain.heard ? <Text style={s.explainIpa}>{`ожидалось /${explain.expected ?? '—'}/ · слышно /${explain.heard ?? '—'}/`}</Text> : null}
        {text.hint ? <Notice text={text.hint} tone="info"/> : null}
      </View>;})() : null}
    </Sheet>
    <Sheet visible={edit !== null} onClose={() => closeEdit()} title="Исправить" subtitle="Изменённые слова можно запомнить в словаре" footer={<Button title="Отправить" size="lg" disabled={!edit?.trim()} onPress={() => closeEdit(edit ?? '')}/>}>
      <TextField value={edit ?? ''} onChangeText={setEdit} multiline autoFocus accessibilityLabel="Исправленный текст" maxLength={4000}/>
      <CorrectionChips recognised={sent} edited={edit ?? ''}/>
    </Sheet>
  </View>;
}

type Turn = {id: string; role: 'user' | 'assistant'; text: string; live?: boolean; failed?: boolean};
/**
 * One turn: the owner's on the right (accent), Gora's on the left (surface) with a label. A long Gora answer shows its spoken part and
 * «Подробнее» for the `<display>` part; the sentence being spoken is highlighted.
 */
function TurnView({turn, current, onEdit, attempt, onWord, lesson}: {turn: Turn; current: string | null; onEdit?: () => void; attempt?: PronResult; onWord?: (word: WordScore) => void; lesson?: boolean}) {
  const [open, setOpen] = useState(false);
  // A scored lesson attempt: the phrase coloured word by word and its score; conversation turns stay plain bubbles.
  if (turn.role === 'user' && attempt?.overall) {
    const tone = TONE[scoreTone(attempt.overall.score)];
    return <View style={s.userRow}>
      <Text style={s.label}>Вы · попытка</Text>
      {/* language-lessons v3: the bubble is what was heard (never the target); the word colours are on the card below. */}
      <View style={[s.userBubble, s.attemptBubble]}>
        <Text style={[s.attemptWord, {flexShrink: 1}]}>{turn.text}</Text>
        <View style={[s.scoreChip, {backgroundColor: tone + '22'}]}><Text style={[s.scoreChipText, {color: tone}]}>{attempt.overall.score}</Text></View>
      </View>
    </View>;
  }
  if (turn.role === 'user') return <Pressable accessibilityRole={onEdit ? 'button' : undefined} accessibilityLabel={onEdit ? `Вы: ${turn.text}. Исправить` : undefined} disabled={!onEdit} onPress={onEdit} style={s.userRow}>
    <Text style={s.label}>{turn.failed ? 'Вы · не отправлено' : 'Вы'}</Text>
    <View style={[s.userBubble, (turn.live || turn.failed) && s.userLive]}><Text style={[s.userText, (turn.live || turn.failed) && {color: palette.muted}]} accessibilityLiveRegion={turn.live ? 'polite' : undefined}>{turn.text}</Text></View>
    {onEdit ? <View style={s.editRow}><Icon name="edit" size={12} color={palette.subtle}/><Text style={s.editHint}>Исправить</Text></View> : null}
  </Pressable>;
  const reply = splitVoiceReply(turn.text), spokenText = stripLessonTags(speakable(reply.speak)).replace(NONVERBAL, '');
  // A `<display>` that only repeats the speech (older replies) is not shown twice; in a lesson the bubble is the coaching line only.
  const flat = (value: string) => stripLessonTags(value).replace(/[*_`#>]/gu, '').replace(/\s+/gu, ' ').replace(/[.!?…]+$/u, '').trim().toLowerCase();
  const details = reply.display && !(spokenText && flat(reply.display).startsWith(flat(spokenText))) ? stripLessonTags(reply.display) : null;
  const at = current ? spokenText.indexOf(current) : -1;
  // 2.0.0-beta.30 lessons: English words stand out (tap = hear them in the English voice) and the phrase to repeat is not printed
  // again — it is on the card right below («I like this city. I like this city» was the owner's «непродуманный» bubble).
  if (lesson && /<(en|repeat)\b/iu.test(reply.speak)) {
    const parts = voiceSegments(reply.speak).filter(part => !part.repeat);
    return <View style={s.gora}>
      <Text style={s.label}>Gora</Text>
      <View style={s.goraBubble}>
        <Text style={s.goraText} selectable>{parts.map((part, index) => {
          // Parts are trimmed: a space goes back between them, except before punctuation («мной: Guten Tag», not «мной:Guten Tag»).
          const text = part.lang !== 'default' ? part.text : speakable(part.text).replace(/\s*(Повторите|Скажите|Repeat)\s*:?\s*$/iu, ' $1 ↓').replace(/\s+/gu, ' ').trim();
          const gap = index > 0 && text && !/^[,.!?:;)»…]/u.test(text) ? ' ' : '';
          return part.lang !== 'default'
            ? <Text key={index}>{gap}<Text style={s.enWord} onPress={() => void tts.speak(tagged(part.text, part.lang, !!part.slow), `w-${Date.now()}`, true)}>{text}</Text></Text>
            : <Text key={index}>{gap}{text}</Text>;
        })}</Text>
        {details ? open ? <View style={s.details}><AiMarkdown text={details}/></View>
          : <Pressable accessibilityRole="button" hitSlop={6} onPress={() => setOpen(true)}><Text style={s.more}>Подробнее</Text></Pressable> : null}
      </View>
    </View>;
  }
  return <View style={s.gora}>
    <Text style={s.label}>Gora</Text>
    <View style={s.goraBubble}>
      {!spokenText && turn.live ? <Text style={[s.goraText, {color: palette.muted}]}>Думаю…</Text>
        : at >= 0 ? <Text style={s.goraText} selectable>{spokenText.slice(0, at)}<Text style={s.speakingNow}>{current}</Text>{spokenText.slice(at + current!.length)}</Text>
        : <Text style={s.goraText} selectable>{spokenText}</Text>}
      {details ? open ? <View style={s.details}><AiMarkdown text={details}/></View>
        : <Pressable accessibilityRole="button" hitSlop={6} onPress={() => setOpen(true)}><Text style={s.more}>Подробнее</Text></Pressable> : null}
    </View>
  </View>;
}

const TONE = {good: palette.success, fair: palette.warning, bad: palette.danger};
const attemptKey = (text: string) => text.trim().toLowerCase().replace(/[.!?,…]+$/u, '');
/** A phrase in the lesson language for the server's voices: `<en>`/`<en slow>` for English, `<lang de>`/`<lang de slow>` for the rest. */
const tagged = (text: string, language: string, slow: boolean) => language === 'en' ? `<en${slow ? ' slow' : ''}>${text}</en>` : `<lang ${language}${slow ? ' slow' : ''}>${text}</lang>`;

/** The lesson plan: one segment per sound (done · now · later), with «Звук 2 из 4 · θ — think, thin». */
function PlanStrip({plan, index}: {plan: LessonState['session'] extends infer S ? S extends {plan: infer P} ? P : never : never; index: number}) {
  const item = plan[index];
  return <View style={s.plan} accessibilityRole="progressbar" accessibilityLabel={`План урока: звук ${index + 1} из ${plan.length}`}>
    <View style={s.planBar}>{plan.map((step, at) => <View key={`${step.sound}-${at}`} style={[s.planSeg, step.status === 'done' ? s.planDone : at === index ? s.planNow : step.status === 'skipped' || step.status === 'later' ? s.planLater : null]}/>)}</View>
    {item ? <Text style={s.planText} numberOfLines={1}>Звук {index + 1} из {plan.length} · <Text style={s.planSound}>{item.sound}</Text>{item.words.length ? ` — ${item.words.slice(0, 3).join(', ')}` : ''}{item.phrase ? ` → «${item.phrase}»` : ''}</Text> : null}
  </View>;
}

/** Pinned above the dock: the phrase to repeat (large), ▶ / ▶ медленно, the last score and its words coloured; «Новая фраза» on change. */
function TargetCard({target, language, result, scoring, fresh, sound, onWord, onRepeat, onQa}: {target: string | null; language: string; result: PronResult | null; scoring: boolean; fresh: boolean; sound: string | null; onWord: (word: WordScore) => void; onRepeat: () => void; onQa: () => void}) {
  const play = (rate: number) => {Native.haptic('confirm'); void tts.speak(tagged(target ?? '', language, rate < 1), `lesson-${Date.now()}`, true);};
  const scored = result?.overall && !fresh ? result : null;
  return <View style={s.targetCard}>
    <View style={s.targetHead}>
      <Text style={s.targetLabel}>{target ? 'Повторите' : 'Урок'}</Text>
      {sound ? <View style={s.soundBadge}><Text style={s.soundText}>звук {sound}</Text></View> : null}
      {fresh ? <View style={s.freshBadge}><Text style={s.freshText}>Новая фраза</Text></View> : null}
      <View style={{flex: 1}}/>
      {scoring ? <Text style={s.partialNote} accessibilityLiveRegion="polite">оцениваю…</Text> : null}
      {scored?.alignment.some(word => word.said === false) ? <Text style={s.partialNote}>часть фразы</Text> : null}
      {scored ? <View style={[s.scoreChip, {backgroundColor: TONE[scoreTone(scored.overall!.score)] + '22'}]}><Text style={[s.scoreChipText, {color: TONE[scoreTone(scored.overall!.score)]}]}>{scored.overall!.score} · {overallLabel(scored.overall!.score)}</Text></View> : null}
    </View>
    {target ? scored?.alignment.length ? <View style={s.targetWords}>{scored.alignment.map((word, index) => <Pressable key={`${word.word}-${index}`} accessibilityRole="button" accessibilityLabel={word.said === false ? `${word.word}, не сказано` : `${word.word}, ${word.score} из 100`} onPress={() => onWord(word)}>
      {/* A partial attempt: the words not said yet are grey and dotted — «не сказано», never red. */}
      <Text style={[s.targetBig, word.said === false ? s.unsaid : {color: TONE[scoreTone(word.score)]}]}>{word.word}</Text>
    </Pressable>)}</View> : <Text style={s.targetBig} selectable>{target}</Text>
      : <Text style={s.cardHint}>Gora даст фразу — она появится здесь. Можно спрашивать по-русски: вопросы не оцениваются.</Text>}
    {target ? <View style={s.targetActions}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Прослушать: ${target}`} onPress={() => play(1)} style={s.listen}><Icon name="play" size={16} color={palette.accent}/><Text style={s.listenText}>Послушать</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`Медленно: ${target}`} onPress={() => play(0.7)} style={s.listen}><Icon name="play" size={16} color={palette.accent}/><Text style={s.listenText}>Медленно</Text></Pressable>
      <View style={{flex: 1}}/>
      <Pressable accessibilityRole="button" accessibilityLabel={`Повторить: ${target}`} onPress={onRepeat} onLongPress={onQa} delayLongPress={1500} style={s.repeat}><Icon name="mic" size={16} color={palette.inverse}/><Text style={s.repeatText}>Сказать</Text></Pressable>
    </View> : null}
  </View>;
}

function SumTile({value, label}: {value: string; label: string}) {
  return <View style={s.sumTile}><Text style={s.sumValue}>{value}</Text><Text style={s.sumLabel}>{label}</Text></View>;
}

/** Practice is remembered while the app runs (re-opening voice mode keeps the toggle). */
let practiceRemembered = false;

/** The scored utterance: overall score, each word coloured by its score (tap → what was off), the target phrase and «Повторить». */
function PracticeCard({result, target, onWord, onRepeat}: {result: PronResult | null; target: string | null; onWord: (word: WordScore) => void; onRepeat: () => void}) {
  const tone = {good: palette.success, fair: palette.warning, bad: palette.danger};
  return <View style={s.card}>
    {target ? <Text style={s.target}>Цель: <Text style={s.targetPhrase}>{target}</Text></Text> : <Text style={s.cardHint}>Скажите фразу по-английски — Gora оценит каждое слово. Попросите: «дай фразу для тренировки».</Text>}
    {result?.pronunciationError ? <Text style={s.cardHint}>Оценка не получилась: {result.pronunciationError}</Text> : null}
    {result?.overall ? <View style={s.scoreRow}>
      <View style={[s.scoreBadge, {backgroundColor: tone[scoreTone(result.overall.score)] + '22'}]}><Text style={[s.scoreValue, {color: tone[scoreTone(result.overall.score)]}]}>{result.overall.score}</Text></View>
      <Text style={s.scoreLabel}>{overallLabel(result.overall.score)}{result.overall.errors ? ` · ${result.overall.errors} ${result.overall.errors === 1 ? 'ошибка' : result.overall.errors < 5 ? 'ошибки' : 'ошибок'}` : ''}</Text>
    </View> : null}
    {result?.alignment.length ? <View style={s.words}>{result.alignment.map((word, index) => <Pressable key={`${word.word}-${index}`} accessibilityRole="button" accessibilityLabel={`${word.word}, ${word.score} из 100`} onPress={() => onWord(word)} style={[s.word, {borderColor: tone[scoreTone(word.score)]}]}>
      <Text style={[s.wordText, {color: tone[scoreTone(word.score)]}]}>{word.word}</Text>
    </Pressable>)}</View> : null}
    {result ? <Text style={s.cardHint}>Нажмите на слово, чтобы увидеть, какой звук не получился.</Text> : null}
    {result || target ? <Pressable accessibilityRole="button" accessibilityLabel={target ? `Повторить: ${target}` : 'Повторить'} onPress={onRepeat} style={s.repeat}><Icon name="mic" size={16} color={palette.inverse}/><Text style={s.repeatText}>Повторить</Text></Pressable> : null}
  </View>;
}

function Control({icon, caption, label, onPress, disabled}: {icon: IconName; caption: string; label: string; onPress: () => void; disabled?: boolean}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled: !!disabled}} disabled={disabled} onPress={onPress} style={({pressed}) => [s.control, pressed && {opacity: .75}]}>
    <View style={s.controlCircle}><Icon name={icon} size={22} color={palette.text}/></View>
    <Text style={s.caption} numberOfLines={2} maxFontSizeMultiplier={1.3}>{caption}</Text>
  </Pressable>;
}

/** The error as a line of the feed: the words, then one word-button. */
export function ErrorLine({code, onRetry, onText}: {code: string; onRetry: () => void; onText: () => void}) {
  const fatalMic = code === 'MIC_PERMISSION_DENIED', noSpeech = code === 'SPEECH_UNAVAILABLE';
  const action = fatalMic ? {label: 'Открыть настройки', press: () => void Linking.openSettings()} : noSpeech ? {label: 'Писать текстом', press: onText} : {label: 'Повторить', press: onRetry};
  return <View style={s.notice} accessibilityLiveRegion="polite">
    <Text style={s.errorText}>{ERROR_TEXT[code] ?? 'Не расслышал — попробуйте ещё раз.'}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel={action.label} hitSlop={8} onPress={action.press} style={s.errorAction}><Text style={s.retry}>{action.label}</Text></Pressable>
  </View>;
}

/**
 * Hold-to-talk: records while pressed, recognises on release. With a screen reader a double tap starts and a second one sends
 * (a held press does not exist there), through `onPress` and the «activate» action.
 */
function HoldButton({holding, onPressIn, onPressOut}: {holding: boolean; onPressIn: () => void; onPressOut: () => void}) {
  const scale = useRef(new Animated.Value(1)).current;
  const [reader, setReader] = useState(false);
  useEffect(() => {
    let on = true;
    void AccessibilityInfo.isScreenReaderEnabled?.().then(value => {if (on) setReader(!!value);}).catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.('screenReaderChanged', value => setReader(!!value));
    return () => {on = false; sub?.remove?.();};
  }, []);
  useEffect(() => {spring(scale, holding ? amount.tapScale : 1, 'press').start();}, [holding, scale]);
  const toggle = () => {if (holding) onPressOut(); else onPressIn();};
  return <Pressable accessibilityRole="button" accessibilityLabel="Удерживайте, чтобы говорить" accessibilityHint="Двойное нажатие: начать, ещё одно: отправить" accessibilityState={{selected: holding}}
    accessibilityActions={[{name: 'activate', label: holding ? 'Отправить' : 'Говорить'}]} onAccessibilityAction={toggle}
    onPress={reader ? toggle : undefined} onPressIn={reader ? undefined : onPressIn} onPressOut={reader ? undefined : onPressOut} style={s.hold}>
    <Animated.View style={[s.holdCircle, holding && s.holdLive, {transform: [{scale}]}]}><Icon name="mic" size={30} color={holding ? palette.onAccent : palette.ink}/></Animated.View>
    <Text style={s.caption} numberOfLines={2} maxFontSizeMultiplier={1.3}>{holding ? 'Отпустите' : 'Удерживайте'}</Text>
  </Pressable>;
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: palette.bg},
  // 2.0.0-beta.27 lesson: plan strip, attempt bubbles, the pinned target card, the summary.
  plan: {paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8, gap: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.line},
  planBar: {flexDirection: 'row', gap: 4},
  planSeg: {flex: 1, height: 4, borderRadius: 2, backgroundColor: palette.sunken},
  planDone: {backgroundColor: palette.success},
  planNow: {backgroundColor: palette.accent},
  planLater: {backgroundColor: palette.lineStrong},
  planText: {fontSize: 13, color: palette.muted},
  planSound: {fontWeight: '700', color: palette.ink},
  enWord: {fontWeight: '700', color: palette.accent},
  attemptBubble: {flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.line},
  attemptWords: {flexDirection: 'row', flexWrap: 'wrap', columnGap: 6, flexShrink: 1},
  attemptWord: {fontSize: 17, fontWeight: '600', color: palette.ink},
  scoreChip: {paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10},
  scoreChipText: {fontSize: 13, fontWeight: '700'},
  targetCard: {marginHorizontal: 16, marginBottom: 8, padding: 16, gap: 8, borderRadius: 16, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.line},
  targetHead: {flexDirection: 'row', alignItems: 'center', gap: 8},
  targetLabel: {fontSize: 12, fontWeight: '700', letterSpacing: .4, textTransform: 'uppercase', color: palette.muted},
  unsaid: {color: palette.subtle, textDecorationLine: 'underline', textDecorationStyle: 'dotted'},
  partialNote: {fontSize: 12, color: palette.muted},
  soundBadge: {paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, backgroundColor: palette.tinted},
  soundText: {fontSize: 12, fontWeight: '700', color: palette.ink},
  freshBadge: {paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, backgroundColor: palette.accentSoft},
  freshText: {fontSize: 12, fontWeight: '700', color: palette.accent},
  targetBig: {fontSize: 24, lineHeight: 32, fontWeight: '700', color: palette.ink},
  targetWords: {flexDirection: 'row', flexWrap: 'wrap', columnGap: 8},
  targetActions: {flexDirection: 'row', alignItems: 'center', gap: 8},
  listen: {flexDirection: 'row', alignItems: 'center', gap: 4, height: 36, paddingHorizontal: 12, borderRadius: 18, backgroundColor: palette.tinted},
  listenText: {fontSize: 14, fontWeight: '600', color: palette.accent},
  sumRow: {flexDirection: 'row', gap: 8},
  sumTile: {flex: 1, padding: 12, borderRadius: 12, backgroundColor: palette.tinted, alignItems: 'center', gap: 2},
  sumValue: {fontSize: 24, fontWeight: '700', color: palette.ink},
  sumLabel: {fontSize: 12, color: palette.muted, textAlign: 'center'},
  // Top bar (fixed, 56 dp): small orb · status + voice/engine · EN · close.
  bar: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, minHeight: 56, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.line},
  barText: {flex: 1, minWidth: 0},
  status: {fontSize: 17, lineHeight: 22, fontWeight: '700', color: palette.ink},
  barMeta: {fontSize: 12, color: palette.subtle},
  barClose: {width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center'},
  // Empty state: the big orb.
  stage: {flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, paddingHorizontal: 24, overflow: 'hidden'},
  hintText: {fontSize: 16, lineHeight: 22, color: palette.muted, textAlign: 'center'},
  // Transcript (most of the height).
  transcriptBox: {flex: 1},
  transcript: {paddingHorizontal: 16, paddingVertical: 16, gap: 16, flexGrow: 1, justifyContent: 'flex-end'},
  label: {fontSize: 12, fontWeight: '700', color: palette.subtle, marginBottom: 4},
  userRow: {alignSelf: 'flex-end', alignItems: 'flex-end', maxWidth: '86%'},
  userBubble: {backgroundColor: palette.accent, borderRadius: 16, borderBottomRightRadius: 4, paddingHorizontal: 16, paddingVertical: 8},
  userLive: {backgroundColor: palette.accentSoft},
  userText: {fontSize: 16, lineHeight: 23, color: palette.inverse},
  gora: {alignSelf: 'flex-start', maxWidth: '94%'},
  goraBubble: {backgroundColor: palette.surfaceAlt, borderRadius: 16, borderBottomLeftRadius: 4, paddingHorizontal: 16, paddingVertical: 8},
  goraText: {fontSize: 16, lineHeight: 24, color: palette.ink},
  speakingNow: {backgroundColor: palette.accentSoft, color: palette.accentInk},
  more: {fontSize: 14, fontWeight: '600', color: palette.accent, marginTop: 8},
  jump: {position: 'absolute', alignSelf: 'center', bottom: 8, flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: palette.ink, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6},
  jumpText: {fontSize: 13, fontWeight: '600', color: palette.inverse},
  // Context tray (pinned above the dock, collapsible).
  tray: {marginHorizontal: 16, marginBottom: 8, backgroundColor: palette.surfaceAlt, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 8, gap: 8},
  trayHead: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44},
  trayTitle: {flex: 1, fontSize: 14, lineHeight: 19, fontWeight: '700', color: palette.ink},
  // Dock (fixed): mute · keyboard · hold-to-talk · stop/close.
  typeRow: {flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingHorizontal: 16, paddingBottom: 8},
  send: {width: 48, height: 48, borderRadius: 24, backgroundColor: palette.accent, alignItems: 'center', justifyContent: 'center'},
  dock: {flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-evenly', columnGap: 4, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 24, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.line},
  details: {marginTop: 8, padding: 12, borderRadius: 12, backgroundColor: palette.tinted},
  card: {alignSelf: 'stretch', gap: 8},
  target: {fontSize: 14, color: palette.muted},
  targetPhrase: {fontSize: 17, fontWeight: '700', color: palette.ink},
  cardHint: {fontSize: 13, lineHeight: 18, color: palette.muted},
  scoreRow: {flexDirection: 'row', alignItems: 'center', gap: 10},
  scoreBadge: {minWidth: 52, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8},
  scoreValue: {fontSize: 20, fontWeight: '800', fontVariant: ['tabular-nums']},
  scoreLabel: {fontSize: 15, fontWeight: '600', color: palette.ink},
  words: {flexDirection: 'row', flexWrap: 'wrap', gap: 6},
  word: {paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, borderWidth: 1.5, backgroundColor: palette.surface},
  wordText: {fontSize: 16, fontWeight: '700'},
  repeat: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, alignSelf: 'flex-start', backgroundColor: palette.accent, borderRadius: 999, paddingHorizontal: 16, paddingVertical: 9},
  repeatText: {fontSize: 14, fontWeight: '700', color: palette.inverse},
  explainLine: {fontSize: 16, lineHeight: 23, color: palette.ink},
  explainIpa: {fontSize: 13, color: palette.muted, fontFamily: 'monospace'},
  editRow: {flexDirection: 'row', alignItems: 'center', gap: 4},
  editHint: {fontSize: 12, fontWeight: '600', color: palette.subtle},
  notice: {flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, paddingHorizontal: 16, paddingVertical: 4},
  retry: {fontSize: 13.5, fontWeight: '600', color: palette.accent, paddingLeft: 4},
  control: {alignItems: 'center', gap: 4, width: 72, minHeight: 48},
  controlCircle: {width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.tinted},
  caption: {fontSize: 12, fontWeight: '500', color: palette.muted, textAlign: 'center'},
  hold: {alignItems: 'center', gap: 4, width: 92, minHeight: 64},
  holdCircle: {width: 64, height: 64, borderRadius: 32, backgroundColor: palette.tinted, borderWidth: 2, borderColor: palette.lineStrong, alignItems: 'center', justifyContent: 'center'},
  holdLive: {backgroundColor: palette.accent, borderColor: palette.accent},
  errorText: {fontSize: 15, lineHeight: 21, color: palette.ink, flexShrink: 1},
  errorAction: {minHeight: 44, justifyContent: 'center'},
});
