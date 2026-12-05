import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, Animated, BackHandler, LayoutAnimation, Modal, PanResponder, PermissionsAndroid, Platform, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View, useWindowDimensions} from 'react-native';
import {SafeAreaProvider} from '../SafeArea';
import {AccountContext, Native, call, errorText} from '../native';
import {followSystemTheme, palette, radius, shadow} from '../theme';
import {ActionSheet, Button, Chip, Icon, IconButton, ToastProvider, useToast, type IconName} from '../ui';
import {AiMarkTile} from '../components/AiMark';
import {AiMarkdown} from '../components/AiMarkdown';
import {DeviceCardView} from '../components/DeviceCardView';
import {accountKey, reconnect, startSession, useSession} from '../gora/session';
import {isRunning, stepsOf, useNativeChat} from '../gora/chat';
import {assistant, type VoiceEvent} from '../gora/assistant';
import {tts, voiceInput, voiceTurn, type DeviceCard} from '../gora/voice';
import {device} from '../gora/device';
import {parseLocal} from './local-commands';
import {onWidgetPrefill, takeWidgetPrefill} from '../gora/widgets';
import {useSpokenAnswer, displayText} from '../gora/speech';
import {recheckAccess, useDeviceAccess} from '../gora/device-access';
import {NO_ACCESS_TITLE} from '../components/NoAccess';
import {noteTargetSpace, rememberNoteSpace} from '../gora/note-target';
import {QUICK, saveLine, type SavedNote} from './overlay-logic';
import type {DeviceChip} from '../gora/device-actions';
import {chipOf, lockedAssistant, type LockedEvent} from '../gora/locked';
import {DeviceConfirmSheet, splitMentions} from '../screens/chat/Conversation';
import {label as stepLabel} from '../ai-text';
import {GoraOrb, type OrbMode} from './GoraOrb';
import {VoiceMode} from '../screens/voice/VoiceMode';
import {LessonVoice} from '../screens/voice/LessonVoice';
import {CorrectionChips} from '../screens/voice/CorrectionChips';
import {tooShort, voiceHint} from '../screens/voice/useVoiceCapture';
import {spring, tween} from '../motion';

const plain = (text: string) => text.replace(/```[\s\S]*?```/gu, ' ').replace(/[*_`#>\[\]()]/gu, '').replace(/\s+/gu, ' ').trim();
const noteTitle = (text: string) => (plain(text.split('\n').find(line => plain(line)) ?? '').slice(0, 60).replace(/[\\/:*?"<>|]/gu, ' ').trim()) || 'Ответ Gora';
type Item = {key: string; kind: 'user'; text: string; note?: string; pending?: boolean} | {key: string; kind: 'answer'; text: string; live?: boolean; steps?: string};
/** The overlay's thread survives a dismiss for this long (the server keeps the whole hub conversation anyway). */
const THREAD_IDLE_MS = 5 * 60_000;
let thread: {subChatId: string; baseline: Set<string>; closedAt: number} | null = null;
/** A request heard on the lock screen that needs the server: sent automatically once the phone is unlocked and connected. */
let afterUnlock: {text: string; at: number} | null = null;
/**
 * 2.0.0-beta.27: the microphone opens as soon as the sheet appears — before the session has reconnected and the hub chat is open
 * (that was 3–4 s of «Подключаемся…» before you could speak). What is heard meanwhile waits here for the chat.
 */
const early: {active: boolean; final: string | null; prefill: string | null; kind: string | null | undefined; ready: Promise<void>} = {active: false, final: null, prefill: null, kind: undefined, ready: Promise.resolve()};
const takeAfterUnlock = () => {const value = afterUnlock && Date.now() - afterUnlock.at < 2 * 60_000 ? afterUnlock.text : null; afterUnlock = null; return value;};

type Mode = 'idle' | 'listen' | 'answer';

/**
 * Gora as the phone's assistant: a compact sheet over the current app (AssistantActivity) in the app's own design
 * system. Voice with live transcription, text, the hub's streamed answer, device-action cards, «Что на экране?» and
 * «Открыть в Gora». Works cold: the session and the tunnel start from here (unlock first when the Keystore needs it).
 */
export function AssistantRoot() {
  return <SafeAreaProvider><ToastProvider><Overlay/></ToastProvider></SafeAreaProvider>;
}

function Overlay() {
  const session = useSession();
  const {height} = useWindowDimensions();
  const enter = useRef(new Animated.Value(0)).current, drag = useRef(new Animated.Value(0)).current, dim = useRef(new Animated.Value(0)).current;
  const scrollY = useRef(0), closing = useRef(false), stopSpeech = useRef<() => void>(() => {});
  useEffect(() => startSession(), []);
  const [earlyListening, setEarlyListening] = useState(false);
  useEffect(() => {
    let alive = true;
    early.active = false; early.final = null; early.prefill = null; early.kind = undefined;
    const off = assistant.onVoice(event => {
      if (!early.active) return;
      if (event.state === 'final') {early.active = false; early.final = event.text.trim() || null; if (alive) setEarlyListening(false);}
      else if (event.state === 'end' || event.state === 'error') {early.active = false; if (alive) setEarlyListening(false);}
    });
    early.ready = (async () => {
      if (Platform.OS !== 'android' || !assistant.available() || afterUnlock) return;
      if (await assistant.keyguardLocked().catch(() => true)) return;   // over the keyguard the lock-screen sheet runs its own flow
      if (!(await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO))) return;
      const prefill = await takeWidgetPrefill();
      if (prefill) {early.prefill = prefill; return;}
      early.kind = await voiceTurn.takeLaunch().catch(() => null);
      if (!alive) return;
      early.active = true; setEarlyListening(true);
      Native.haptic('toggle');
      void assistant.listen('ru-RU', {mode: 'auto'});
    })().catch(() => {});
    return () => {alive = false; off();};
  }, []);
  // The palette is fixed per JS start: a theme switched while Gora ran in the background must reload before the sheet shows.
  useEffect(() => followSystemTheme(() => Native.reloadUi()), []);
  useEffect(() => {spring(enter, 1, 'smooth').start();}, [enter]);
  const close = useCallback(() => {
    if (closing.current) return; closing.current = true;
    stopSpeech.current();
    void assistant.stopListening();
    void lockedAssistant.close();
    tween(enter, 0, 'sheetExit').start(() => void assistant.close());
  }, [enter]);
  useEffect(() => {const sub = BackHandler.addEventListener('hardwareBackPress', () => {close(); return true;}); return () => sub.remove();}, [close]);
  // Swipe the sheet down to dismiss (from the header / handle, or from the feed when it is scrolled to the top).
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_e, g) => g.dy > 14 && g.dy > Math.abs(g.dx) * 1.5 && scrollY.current <= 0,
    onPanResponderMove: (_e, g) => drag.setValue(Math.max(0, g.dy)),
    onPanResponderTerminationRequest: () => false,
    onPanResponderRelease: (_e, g) => {if (g.dy > 90 || g.vy > 1) close(); else spring(drag, 0, 'release').start();},
    onPanResponderTerminate: () => spring(drag, 0, 'release').start(),
  }), [drag, close]);
  const connected = session.phase === 'connected' || (session.phase === 'connecting' && !!session.identity);
  // 2.0.0-beta.9: over the lock screen the sheet works without the server (phone commands) and never asks for Gora's PIN.
  const [locked, setLocked] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    const check = () => void assistant.keyguardLocked().then(value => {if (alive) setLocked(value);}).catch(() => {if (alive) setLocked(false);});
    check(); const timer = setInterval(check, 1000);
    return () => {alive = false; clearInterval(timer);};
  }, []);
  const translateY = Animated.add(enter.interpolate({inputRange: [0, 1], outputRange: [220, 0]}), drag);
  const scrim = Animated.multiply(enter, dim.interpolate({inputRange: [0, 1], outputRange: [.08, 1]}));
  return <View style={s.fill}>
    <Animated.View style={[StyleSheet.absoluteFill, {backgroundColor: palette.overlay, opacity: connected ? scrim : enter}]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Закрыть ассистента" style={s.fill} onPress={close}/>
    </Animated.View>
    <Animated.View {...pan.panHandlers} style={[s.sheet, {maxHeight: height * .86, opacity: enter.interpolate({inputRange: [0, .4, 1], outputRange: [0, 1, 1]}), transform: [{translateY}]}]}>
      {locked === null || (locked && session.phase === 'boot') ? null
        // Over the keyguard only the lock-screen sheet, never the owner's hub (server turns go through the locked runner, src/gora/locked.ts).
        : locked && (connected || session.enrollmentsCount > 0) ? <LockedAssistant close={close} dim={dim} stopSpeech={stopSpeech}/>
        : connected ? <AccountContext.Provider value={accountKey(session)}><AssistantGate close={close} dim={dim} scrollY={scrollY} stopSpeech={stopSpeech}/></AccountContext.Provider>
        : <Connecting close={close} dim={dim} listening={earlyListening}/>}
    </Animated.View>
  </View>;
}

/** The sheet's header: Gora's mark, name and the current state (announced to screen readers), then the actions. */
function Header({status, live, mark = true, children}: {status: string; live?: boolean; mark?: boolean; children?: React.ReactNode}) {
  return <View style={s.header}>
    {mark ? <AiMarkTile size={30} live={live}/> : null}
    <View style={s.titles}>
      <Text style={s.title} accessibilityRole="header">Gora</Text>
      <Text style={s.status} numberOfLines={1} accessibilityLiveRegion="polite">{status}</Text>
    </View>
    {children}
  </View>;
}

/** Not connected yet: unlock (when locked) → tunnel → session, without the user doing anything but confirming who they are. */
function Connecting({close, dim, listening}: {close: () => void; dim: Animated.Value; listening: boolean}) {
  const session = useSession();
  const [failure, setFailure] = useState<string | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => {spring(dim, 1, 'smooth').start();}, [dim]);
  const attempt = useCallback(async (byUser = false) => {
    // Never pop the device's unlock screen by itself (beta.9): over the keyguard the LockedAssistant handles requests.
    const keyguard = await assistant.keyguardLocked();
    if (keyguard && !byUser) return;
    setBusy(true); setFailure(null);
    if (keyguard && !(await assistant.dismissKeyguard())) {setBusy(false); setFailure('UNLOCK_CANCELLED'); return;}
    const code = await reconnect(); setBusy(false);
    // LOCKED here means the Keystore wants the owner (the 30 s after unlocking passed): that is a question, not an error.
    if (code) setFailure(code === 'LOCKED' && !keyguard ? 'UNLOCK_CANCELLED' : code);
  }, []);
  const tried = useRef(false);
  useEffect(() => {if (session.phase !== 'boot' && session.enrollmentsCount > 0 && !tried.current) {tried.current = true; void attempt();}}, [session.phase, session.enrollmentsCount, attempt]);
  const enrolled = session.enrollmentsCount > 0;
  const connecting = busy || session.phase === 'boot';
  return <View style={s.connect}>
    <View style={s.handle}/>
    <Header status={!enrolled && session.phase !== 'boot' ? 'Телефон не подключён' : connecting ? (listening ? 'Слушаю… · подключаюсь' : 'Подключаюсь…') : 'Нет подключения'} live={connecting}>
      <IconButton name="close" label="Закрыть" size={44} color={palette.muted} onPress={close}/>
    </Header>
    <View style={s.connectBody}>
      {!enrolled && session.phase !== 'boot' ? <Text style={s.note}>Подключите телефон к серверу Gora в приложении — после этого ассистент заработает поверх любых приложений.</Text>
        : failure && failure !== 'UNLOCK_CANCELLED' ? <Text style={s.note}>{errorText(failure)}</Text>
        : failure ? <Text style={s.note}>Подтвердите, что это вы, — ключ подключения хранится в Android Keystore.</Text>
        : connecting ? <ActivityIndicator color={palette.accent} style={{marginVertical: 14}}/> : null}
      <View style={s.connectActions}>
        {enrolled && !busy ? <Button title="Подключиться" icon="unlock" size="lg" onPress={() => void attempt(true)}/> : null}
        <Button title="Открыть Gora" variant="tonal" onPress={() => void assistant.openGora('home')}/>
      </View>
    </View>
  </View>;
}

type LockedTurn = {key: string; heard: string; state: 'running' | 'ok' | 'error' | 'unlock'; text: string; cards: DeviceCard[]; chips: DeviceChip[]; answer?: string; server?: boolean};

/**
 * The sheet over the keyguard. Phone commands (call, alarms, timers, flashlight, DND, media, navigation, time) are understood and run
 * right here — no server, no unlock. Anything else goes to the server through the locked runner when the lock-screen credential is
 * provisioned (its own tunnel key + `gla_` token, «Экран блокировки» sub-chat, lock-screen tools only): the streamed answer, device
 * cards and a spoken reply. When the server needs the owner's data (unlock marker) or the runner is unavailable, the sheet says and
 * speaks «Разблокируйте телефон, чтобы продолжить», asks the system for a device unlock (never Gora's PIN) and the request continues by
 * itself in the main hub once the phone is unlocked and connected.
 */
function LockedAssistant({close, dim, stopSpeech}: {close: () => void; dim: Animated.Value; stopSpeech: React.MutableRefObject<() => void>}) {
  const [voice, setVoice] = useState<VoiceEvent['state'] | 'idle'>('idle'), [level, setLevel] = useState(0), [heard, setHeard] = useState('');
  const [turns, setTurns] = useState<LockedTurn[]>([]), [hint, setHint] = useState(''), [typing, setTyping] = useState(false), [draft, setDraft] = useState('');
  const [remote, setRemote] = useState(false);
  const handled = useRef(false), remoteRef = useRef(false);
  // «Подтверждать перед отправкой» holds over the keyguard too: the recognised text lands in the input, nothing goes out by itself.
  const confirmLocked = useRef(true);
  useEffect(() => {void voiceInput.settings().then(value => {confirmLocked.current = value.confirm;}).catch(() => {confirmLocked.current = true;});}, []);   // A-05: an unreadable setting means «ask first»
  /** Locked-runner request key → the turn it answers; events that arrive before `ask` resolves wait in [early]. */
  const requests = useRef(new Map<string, {key: string; text: string}>()), early = useRef(new Map<string, LockedEvent[]>());
  remoteRef.current = remote;
  stopSpeech.current = () => {void tts.stop();};
  useEffect(() => {spring(dim, 1, 'smooth').start();}, [dim]);
  useEffect(() => {
    let alive = true;
    void lockedAssistant.status().then(status => {if (alive) setRemote(status.available);});
    return () => {alive = false; void lockedAssistant.close();};
  }, []);
  const say = (text: string) => {if (tts.available() && text) void tts.speak(text, `locked-${Date.now()}`, true);};
  const update = (key: string, patch: Partial<LockedTurn>) => setTurns(list => list.map(turn => turn.key === key ? {...turn, ...patch} : turn));
  /** Needs the owner's data: device unlock only (never Gora's PIN), then the request continues by itself in the main hub. */
  const needUnlock = useCallback(async (key: string, text: string, speak = true) => {
    update(key, {state: 'unlock', text: 'Разблокируйте телефон, чтобы продолжить', answer: undefined});
    if (speak) say('Разблокируйте телефон, чтобы продолжить');
    afterUnlock = {text, at: Date.now()};
    if (!(await assistant.dismissKeyguard())) {afterUnlock = null; update(key, {state: 'error', text: 'Телефон не разблокирован — запрос не отправлен'});}
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** One `lockedRun` event of a request this sheet made. */
  const apply = useCallback((event: LockedEvent, request: {key: string; text: string}) => {
    if (event.state === 'running') update(request.key, {text: 'Думаю…'});
    else if (event.state === 'text') update(request.key, {answer: event.text});
    else if (event.state === 'card') {
      const chip = chipOf(event);
      if (chip) setTurns(list => list.map(turn => turn.key === request.key ? {...turn, chips: [...turn.chips.filter(item => item.id !== chip.id), chip]} : turn));
    } else if (event.state === 'done') {
      requests.current.delete(event.key);
      update(request.key, {state: 'ok', text: '', answer: event.text});
      say(plain(event.text ?? ''));
    } else {
      // unlock (request_unlock / needsUnlock / LOCKED_UNSUPPORTED / refused token) or a failure: the main hub continues after the unlock.
      requests.current.delete(event.key);
      void needUnlock(request.key, request.text);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needUnlock]);
  useEffect(() => lockedAssistant.onEvent(event => {
    const request = requests.current.get(event.key);
    if (request) {apply(event, request); return;}
    const waiting = early.current.get(event.key) ?? [];
    if (early.current.size < 8 && waiting.length < 64) early.current.set(event.key, [...waiting, event]);
  }), [apply]);
  const run = useCallback(async (text: string, byVoice = false) => {
    const key = String(Date.now()), command = parseLocal(text);
    // A lone word that is no phone command is noise or a cut-off phrase: never pop the unlock screen for it.
    if (!command && text.trim().split(/\s+/u).length < 2) {setHint('Не расслышал — попробуйте ещё раз.'); return;}
    setTurns(list => [...list.slice(-2), {key, heard: text, state: 'running', text: command ? 'Выполняю…' : '', cards: [], chips: []}]);
    if (!command) {
      // The server over the keyguard: the locked runner (lock-screen tools only, its own sub-chat); otherwise unlock first.
      if (remoteRef.current) {
        update(key, {text: 'Думаю…', server: true});
        try {
          const request = await lockedAssistant.ask(text, byVoice);
          const pending = {key, text};
          requests.current.set(request, pending);
          const waiting = early.current.get(request) ?? []; early.current.delete(request);
          for (const event of waiting) if (requests.current.has(request)) apply(event, pending);
          return;
        } catch {/* the runner is unavailable: unlock instead */}
      }
      await needUnlock(key, text);
      return;
    }
    if (command.kind === 'say') {update(key, {state: 'ok', text: command.text}); say(command.text); return;}
    if (command.kind === 'action') {
      const outcome = await device.action(command.input);
      update(key, {state: outcome.ok ? 'ok' : 'error', text: outcome.chip || outcome.detail, cards: outcome.card ? [outcome.card] : []});
      say(outcome.chip || (outcome.ok ? 'Готово' : 'Не получилось'));
      return;
    }
    // «Позвони маме»: the phone's contacts (relations, nicknames) → the best match → the call (the call screen shows over the lock screen).
    let found: {id?: string | number; name?: string} | undefined; const cards: DeviceCard[] = [];
    for (const query of command.queries) {
      const search = await device.action({action: 'contacts.search', query});
      const list = (search.result as {contacts?: {id?: string | number; name?: string}[]} | undefined)?.contacts ?? [];
      if (search.card && !list.length) continue;
      if (list.length) {found = list[0]; if (search.card) cards.push(search.card); break;}
      if (!search.ok) {update(key, {state: 'error', text: search.chip || search.detail}); say(search.chip || 'Не получилось'); return;}
    }
    if (!found) {const text2 = `Не нашёл «${command.spoken}» в контактах`; update(key, {state: 'error', text: text2}); say(text2); return;}
    const callOutcome = await device.action({action: 'phone.call', contactId: String(found.id ?? '')});
    if (callOutcome.card) cards.push(callOutcome.card);
    update(key, {state: callOutcome.ok ? 'ok' : 'error', text: callOutcome.chip || callOutcome.detail, cards});
    if (!callOutcome.ok) say(callOutcome.chip || 'Не получилось позвонить');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apply, needUnlock]);
  const begin = useCallback(async () => {
    const granted = Platform.OS !== 'android' || await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO) || await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO) === PermissionsAndroid.RESULTS.GRANTED;
    if (!granted) {setHint('Разрешите микрофон, чтобы говорить с Gora.'); return;}
    void tts.stop(); handled.current = false; setHint(''); setHeard(''); setVoice('listening'); Native.haptic('toggle');
    void assistant.listen('ru-RU');
  }, []);
  useEffect(() => assistant.onVoice(event => {
    if (event.state === 'level') {setLevel(event.level); return;}
    setVoice(event.state === 'final' || event.state === 'end' || event.state === 'error' ? 'idle' : event.state);
    if (event.state === 'partial') setHeard(event.text);
    if (event.state === 'final' && event.text && !handled.current) {
      handled.current = true; setHeard('');
      if (confirmLocked.current) {setDraft(event.text.trim()); setTyping(true);} else void run(event.text, true);
    }
    if (event.state === 'error') setHint(event.text === 'MIC_PERMISSION_DENIED' ? 'Разрешите микрофон, чтобы говорить с Gora.' : event.text === 'SPEECH_UNAVAILABLE' ? 'Распознавание речи недоступно на заблокированном телефоне — разблокируйте его.' : 'Не расслышал — попробуйте ещё раз.');
  }), [run]);
  useEffect(() => {
    void voiceTurn.takeLaunch().catch(() => null).then(async () => {
      const prefill = await takeWidgetPrefill();
      if (prefill) {setDraft(prefill); setTyping(true);} else void begin();
    });
    return () => {void assistant.stopListening();};
  }, [begin]);
  const listening = voice === 'listening' || voice === 'level' || voice === 'partial', processing = voice === 'processing';
  const busy = turns.some(turn => turn.state === 'running');
  const status = listening ? 'Слушаю…' : processing ? 'Распознаю…' : busy ? 'Выполняю…' : hint ? 'Не получилось' : 'Телефон заблокирован';
  return <View style={{flexShrink: 1}}>
    <View style={s.handle}/>
    <Header status={status} live={busy}><IconButton name="close" label="Закрыть" size={44} color={palette.muted} onPress={close}/></Header>
    <ScrollView style={s.feedBox} contentContainerStyle={s.feed} showsVerticalScrollIndicator={false}>
      {turns.map(turn => <View key={turn.key} style={{gap: 10}}>
        <View style={s.userRow}><Text style={s.user}>{turn.heard}</Text></View>
        <View style={s.answerRow}>
          <View style={s.answer}>
            {turn.cards.map((card, index) => <DeviceCardView key={index} card={card}/>)}
            {turn.chips.map(chip => chip.card ? <DeviceCardView key={chip.id} card={chip.card}/> : <ActionChip key={chip.id} chip={chip}/>)}
            {turn.answer && turn.state !== 'unlock' ? <AiMarkdown text={displayText(turn.answer)}/> : null}
            {turn.state === 'unlock' ? <View style={[s.actionChip, {backgroundColor: palette.accentSoft}]}><Icon name="unlock" size={15} color={palette.accent}/><Text style={s.actionChipText}>{turn.text}</Text></View>
              : turn.text && !(turn.server && turn.answer) ? <ActionChip chip={{id: turn.key, state: turn.state, text: turn.text}}/> : null}
          </View>
        </View>
      </View>)}
      {!turns.length && !listening && !processing ? <Text style={s.lockedHint}>{remote
        ? 'Без разблокировки: позвонить, будильник, таймер, фонарик, «не беспокоить», музыка, маршрут, а ещё напоминания, задачи, заметки, расписание на сегодня, привычки и вопросы. Остальное — после разблокировки телефона.'
        : 'Без разблокировки: позвонить, будильник, таймер, фонарик, «не беспокоить», музыка, маршрут, время. Остальное — после разблокировки телефона.'}</Text> : null}
    </ScrollView>
    {listening || processing ? <View style={s.stage}><GoraOrb mode={listening ? 'listen' : 'think'} level={level} size={72}/><Text style={[s.heard, !heard && {color: palette.subtle}]} accessibilityLiveRegion="polite">{heard || (processing ? 'Секунду…' : 'Говорите — я слушаю')}</Text></View> : null}
    {hint ? <View style={s.hintBox} accessibilityLiveRegion="polite"><Text style={s.hintText}>{hint}</Text></View> : null}
    <View style={s.footer}>
      {typing
        ? <View style={s.inputPill}><TextInput value={draft} onChangeText={setDraft} autoFocus placeholder="Например: позвони маме" placeholderTextColor={palette.subtle} selectionColor={palette.accent} style={s.input} maxLength={300} accessibilityLabel="Команда для Gora" returnKeyType="send" onSubmitEditing={() => {const value = draft.trim(); if (value) {setDraft(''); setTyping(false); void run(value);}}}/></View>
        : <Pressable accessibilityRole="button" accessibilityLabel={listening ? 'Остановить запись' : 'Нажмите, чтобы говорить'} disabled={processing} onPress={() => listening ? (void assistant.stopListening(), setVoice('idle')) : void begin()} style={({pressed}) => [s.talk, listening && s.talkLive, pressed && {opacity: .8}]}>
          <Icon name="mic" size={18} color={listening ? palette.accent : palette.muted}/>
          <Text style={[s.talkText, listening && {color: palette.accentInk}]} numberOfLines={1}>{listening ? 'Слушаю — нажмите, чтобы остановить' : processing ? 'Распознаю…' : 'Нажмите и говорите'}</Text>
        </Pressable>}
      {typing && draft.trim()
        ? <Pressable accessibilityRole="button" accessibilityLabel="Отправить" onPress={() => {const value = draft.trim(); setDraft(''); setTyping(false); void run(value);}} style={s.send}><Icon name="send" size={17} color="#FFFFFF"/></Pressable>
        : <IconButton name={typing ? 'mic' : 'keyboard'} label={typing ? 'Говорить голосом' : 'Написать текстом'} size={38} color={palette.muted} onPress={() => {if (typing) {setTyping(false); void begin();} else {void assistant.stopListening(); setVoice('idle'); setTyping(true);}}}/>}
    </View>
  </View>;
}

/** Result of a device action without a card: running / done / failed, in the chat's chip colours. */
function ActionChip({chip}: {chip: DeviceChip}) {
  const tone = chip.state === 'running' ? palette.tinted : chip.state === 'ok' ? palette.successSoft : palette.dangerSoft;
  return <View accessibilityLiveRegion="polite" style={[s.actionChip, {backgroundColor: tone}]}>
    {chip.state === 'running' ? <ActivityIndicator size="small" color={palette.accent}/> : <Icon name={chip.state === 'ok' ? 'check-circle' : 'alert'} size={15} color={chip.state === 'ok' ? palette.success : palette.danger}/>}
    <Text style={s.actionChipText} numberOfLines={2}>{chip.text}</Text>
  </View>;
}

/** A role without `chats`: the assistant talks through the chat, so the feed says so (one line, the same words as everywhere). */
function AssistantGate(props: {close: () => void; dim: Animated.Value; scrollY: React.MutableRefObject<number>; stopSpeech: React.MutableRefObject<() => void>}) {
  const access = useDeviceAccess();
  useEffect(() => {void recheckAccess(); spring(props.dim, 1, 'smooth').start();}, [props.dim]);
  if (access.canRead('chats')) return <Assistant {...props}/>;
  return <View>
    <View style={s.handle}/>
    <Header status="Недоступно"><IconButton name="close" label="Закрыть" size={44} color={palette.muted} onPress={props.close}/></Header>
    <Text style={s.note} accessibilityLiveRegion="polite">{NO_ACCESS_TITLE}</Text>
  </View>;
}

function Assistant({dim, scrollY, stopSpeech, close}: {dim: Animated.Value; scrollY: React.MutableRefObject<number>; stopSpeech: React.MutableRefObject<() => void>; close: () => void}) {
  const chat = useNativeChat({kind: 'hub'});
  const {view} = chat;
  const toast = useToast();
  const [text, setText] = useState(''), [voice, setVoice] = useState<VoiceEvent['state'] | 'idle'>('idle'), [level, setLevel] = useState(0);
  const [screen, setScreen] = useState({screenshot: false, text: false}), [useScreen, setUseScreen] = useState(false), [sending, setSending] = useState(false);
  // A problem is a line in the feed; its «Повторить» repeats the action that failed (no button when nothing can be repeated).
  const [problemState, setProblemState] = useState<{text: string; retry?: () => void} | null>(null);
  const hint = problemState?.text ?? '';
  const setHint = useCallback((text: string, retry?: () => void) => setProblemState(text ? {text, retry} : null), []);
  const [typing, setTyping] = useState(false), [plus, setPlus] = useState(false), [saved, setSaved] = useState<Record<string, SavedNote>>({}), [moving, setMoving] = useState<string | null>(null);
  const [spaces, setSpaces] = useState<Array<{id: string; name: string}>>([]);
  const [menu, setMenu] = useState<{key: string; text: string} | null>(null), [cursor, setCursor] = useState<{start: number; end: number} | undefined>();
  // 2.0.0-beta.13: hold-to-talk, «Подтверждать перед отправкой» (the text lands in the input), «Исправить» chips and the full-screen voice mode.
  const [holding, setHolding] = useState(false), [recognised, setRecognised] = useState(''), [talk, setTalk] = useState(false);
  const holdRef = useRef(false), confirm = useRef(false), talkRef = useRef(false); talkRef.current = talk;
  useEffect(() => {if (voiceInput.available()) void voiceInput.settings().then(value => {confirm.current = value.confirm;}).catch(() => {});}, []);
  const baseline = useRef<Set<string> | null>(null), voiceSent = useRef(false), scroll = useRef<React.ComponentRef<typeof ScrollView>>(null), launch = useRef<Promise<string | null> | null>(null);
  const running = isRunning(view);
  const viewRef = useRef(view); viewRef.current = view;
  const spoken = useSpokenAnswer(view, true);
  stopSpeech.current = spoken.stop;
  // Only what is asked in this overlay is shown: remember the hub's history at the moment it opened.
  if (view && view.subChatId && !chat.opening && baseline.current === null) {
    // One thread per «session» with the sheet: reopened (button, wake word) within 5 min, it shows the earlier turns too.
    const recent = thread && thread.subChatId === view.subChatId && Date.now() - thread.closedAt < THREAD_IDLE_MS;
    baseline.current = recent && thread ? thread.baseline : new Set(view.history.map(message => message.id));
  }
  const threadSub = view?.subChatId ?? null;
  useEffect(() => () => {if (baseline.current && threadSub) thread = {subChatId: threadSub, baseline: baseline.current, closedAt: Date.now()};}, [threadSub]);
  const fresh = baseline.current ? (view?.history ?? []).filter(message => !baseline.current?.has(message.id)) : [];
  const live = !!view && running;
  const listening = voice === 'listening' || voice === 'level' || voice === 'partial';
  const processing = voice === 'processing';
  useEffect(() => {launch.current = early.ready.then(() => early.kind !== undefined ? early.kind ?? null : voiceTurn.takeLaunch().catch(() => null)); void assistant.screenContext().then(setScreen); return () => {void assistant.stopListening(); void assistant.discardScreen();};}, []);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = fresh.map(message => message.role === 'user'
      ? {key: message.id, kind: 'user', text: splitMentions(message.text).text || message.text, note: splitMentions(message.text).mentions.includes('Экран телефона') ? 'С экраном телефона' : undefined}
      : {key: message.id, kind: 'answer', text: message.text});
    if (view?.pendingMessage) out.push({key: 'pending', kind: 'user', text: splitMentions(view.pendingMessage.text).text, pending: true, note: view.phase === 'sending' ? 'Отправляется…' : undefined});
    if (live && view) {
      const current = stepsOf(view.details, true).find(step => step.ok === undefined);
      out.push({key: 'live', kind: 'answer', text: view.streamText, live: true, steps: current ? stepLabel(current.label) : ''});
    }
    return out;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh.length, view?.history, view?.pendingMessage, view?.streamText, view?.details, view?.phase, live]);
  const chips = chat.deviceChips.slice(-3);
  const hasTurns = items.length > 0 || chips.length > 0;
  const mode: Mode = hasTurns ? 'answer' : listening || processing ? 'listen' : 'idle';
  const lastAnswer = [...items].reverse().find(item => item.kind === 'answer' && item.text);
  const thinking = items.find((item): item is Extract<Item, {kind: 'answer'}> => item.kind === 'answer' && !!item.live);
  const prevMode = useRef<Mode>(mode);
  useLayoutEffect(() => {
    if (prevMode.current !== mode) LayoutAnimation.configureNext({duration: 320, create: {type: 'easeInEaseOut', property: 'opacity'}, update: {type: 'spring', springDamping: .8}, delete: {type: 'easeInEaseOut', property: 'opacity'}});
    prevMode.current = mode;
  }, [mode]);
  useEffect(() => {spring(dim, mode === 'idle' ? 0 : 1, 'smooth').start();}, [mode, dim]);

  const send = useCallback(async (value: string, byVoice = false) => {
    const question = value.trim();
    if (!question || sending) return false;
    setSending(true); setHint('');
    try {
      let message = question;
      if (useScreen) {
        const shown = await assistant.attachScreen().catch(failure => {setHint(errorText(failure)); return '';});
        message = shown ? `Что сейчас на экране телефона (текст экрана):\n${shown.slice(0, 3000)}\n\nВопрос: ${question}` : `${question}\n\n(К сообщению приложен снимок экрана телефона.)`;
        setUseScreen(false); setScreen({screenshot: false, text: false});
      }
      void voiceTurn.mark(byVoice);
      if (byVoice) spoken.arm();
      const ok = await chat.submit(message);
      if (ok) {setText(''); setTyping(false); setRecognised('');}
      else {void voiceTurn.mark(false); setHint('Не удалось отправить — попробуйте ещё раз.', () => void sendRef.current(value, byVoice));}
      return ok;
    } finally {setSending(false);}
  }, [chat, sending, useScreen, spoken, setHint]);
  const sendRef = useRef(send); sendRef.current = send;

  const beginRef = useRef<(ask: boolean) => void>(() => {});
  const begin = useCallback(async (ask: boolean, mode: 'auto' | 'hold' = 'auto') => {
    if (Platform.OS === 'android') {
      const granted = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO) || (ask && await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO) === PermissionsAndroid.RESULTS.GRANTED);
      if (!granted) {if (ask) setHint('Разрешите микрофон, чтобы говорить с Gora.', () => beginRef.current(true)); return;}
    }
    if (voiceInput.available()) void voiceInput.settings().then(value => {confirm.current = value.confirm;}).catch(() => {});
    spoken.stop(); voiceSent.current = false; setHint(''); setText(''); setRecognised(''); setTyping(false); setVoice('listening');
    holdRef.current = mode === 'hold'; setHolding(mode === 'hold');
    Native.haptic(mode === 'hold' ? 'longPress' : 'toggle');
    void assistant.listen('ru-RU', {mode});
  }, [spoken, setHint]);
  beginRef.current = begin;
  const listen = useCallback(() => {
    if (listening) {void assistant.stopListening(); setVoice('idle'); return;}
    void begin(true);
  }, [listening, begin]);
  /** Press-and-hold on the microphone: record while held, recognise on release. */
  const holdStart = useCallback(() => {if (listening) void assistant.stopListening(); void begin(true, 'hold');}, [listening, begin]);
  const holdEnd = useCallback(() => {if (!holdRef.current) return; holdRef.current = false; setHolding(false); setVoice('processing'); void assistant.finishListening();}, []);
  useEffect(() => assistant.onVoice(event => {
    if (talkRef.current) return; // voice mode owns the microphone
    if (event.state === 'level') {setLevel(event.level); return;}
    if (event.state === 'bargeIn' || event.state === 'speech') return;
    setVoice(event.state === 'final' || event.state === 'end' || event.state === 'error' ? 'idle' : event.state);
    if (event.state === 'final' || event.state === 'end' || event.state === 'error') {holdRef.current = false; setHolding(false);}
    if (event.state === 'partial') setText(event.text);
    if (event.state === 'final' && event.text.trim()) {
      const heard = event.text.trim(); setText(heard);
      early.active = false;
      if (!viewRef.current?.canSend) {early.final = heard; return;}   // the chat is still opening: sent by the start effect
      if (voiceSent.current) return; voiceSent.current = true;
      // «Подтверждать перед отправкой» or a lone syllable: into the input with «Отправить», never sent by itself.
      if (confirm.current || tooShort(heard)) {setRecognised(heard); setCursor({start: heard.length, end: heard.length}); setTyping(true); return;}
      void send(heard, true);
    }
    if (event.state === 'error') setHint(voiceHint(event.text), () => beginRef.current(true));
  }), [send]);
  const openTalk = useCallback(() => {
    if (listening) void assistant.stopListening();
    spoken.stop(); setVoice('idle'); setHint(''); setTyping(false); setText(''); Native.haptic('toggle');
    talkRef.current = true; setTalk(true);
  }, [listening, spoken]);
  const closeTalk = useCallback(() => {talkRef.current = false; setTalk(false);}, []);
  const [lesson, setLesson] = useState<{subChatId?: string; language?: string} | null>(null);
  // Like the system assistant: start listening right away (the wake word always does, and may ask for the microphone).
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !view || !assistant.available()) return;
    // A request from the lock screen goes out once the hub chat is open (not while it is still being selected).
    if (afterUnlock && (!view.subChatId || chat.opening || !view.canSend)) return;
    if (early.final && (!view.subChatId || chat.opening || !view.canSend)) return;
    started.current = true;
    void early.ready.then(async () => {
      // Heard before the chat was ready: send it now; still listening: keep that utterance going.
      const heardEarly = early.final; early.final = null;
      if (heardEarly) {voiceSent.current = true; if (confirm.current || tooShort(heardEarly)) {setText(heardEarly); setRecognised(heardEarly); setTyping(true);} else void send(heardEarly, true); return;}
      if (early.active) {voiceSent.current = false; setVoice('listening'); return;}
      if (early.prefill) {const prefill = early.prefill; early.prefill = null; startTyping(prefill); return;}
      const pending = takeAfterUnlock();
      if (pending) {
        // A-05: carried over from the lock screen it ALWAYS waits in the input for a tap, whatever «Подтверждать перед отправкой» says: the owner's
        // unlock proves who they are, not that they approve what somebody else dictated over the keyguard.
        setText(pending); setRecognised(pending); setTyping(true);
        return;
      }
      void (launch.current ?? Promise.resolve(null)).then(async kind => {
        // Widget chips («Напомни », «Позвони »…) open the sheet with the start of the request typed in.
        const prefill = await takeWidgetPrefill();
        if (prefill) startTyping(prefill); else void begin(kind === 'wake');
      });
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, begin, chat.opening]);

  // A final that arrived while the chat was still opening (after the start effect ran).
  useEffect(() => {
    if (!started.current || !early.final || !view?.canSend || chat.opening) return;
    const heard = early.final; early.final = null; voiceSent.current = true;
    if (confirm.current || tooShort(heard)) {setText(heard); setRecognised(heard); setTyping(true);} else void send(heard, true);
  }, [view?.canSend, chat.opening, voice]); // eslint-disable-line react-hooks/exhaustive-deps

  const startTyping = (prefill = '') => {
    spoken.stop();
    if (listening) {void assistant.stopListening(); setVoice('idle');}
    setText(prefill); setCursor({start: prefill.length, end: prefill.length}); setTyping(true);
  };
  const toggleTyping = () => {if (typing) {setText(''); setTyping(false);} else startTyping();};
  // A widget chip tapped while the sheet is open (2.0.0-beta.13): its text replaces the input; a recognised sentence stays the
  // reference for «Запомнить» chips.
  const typeRef = useRef(startTyping); typeRef.current = startTyping;
  useEffect(() => onWidgetPrefill(() => void takeWidgetPrefill().then(prefill => {if (prefill) typeRef.current(prefill);})), []);
  const share = (answer: string) => void Share.share({message: answer}).catch(() => {});
  const copy = (answer: string) => {Native.copyText(answer); toast.show('Скопировано', 'info');};
  /** «Сохранить в заметки»: the last space used (ОП-6); the feed says where it went, with «Открыть» and «Изменить». */
  const save = async (key: string, answer: string) => {
    if (saved[key]) return;
    try {
      const list = await call<Array<{id: string; name: string}>>('diary.spacesList', {});
      const target = noteTargetSpace(list) ?? list[0];
      if (!target) throw new Error('NO_SPACE');
      const row = await call<{id?: string; revision?: number}>('diary.entriesCreate', {spaceId: target.id, folderId: null, title: noteTitle(answer), contentMarkdown: answer}, true);
      rememberNoteSpace(target.id, target.name); setSpaces(list);
      setSaved(previous => ({...previous, [key]: {spaceId: target.id, space: target.name, id: row?.id ?? '', revision: row?.revision ?? 1}}));
    } catch (failure) {setHint(errorText(failure), () => void save(key, answer));}
  };
  const moveTo = async (key: string, to: {id: string; name: string}) => {
    const note = saved[key]; setMoving(null);
    if (!note || note.spaceId === to.id) return;
    try {
      if (note.id) await call('diary.entriesUpdate', {id: note.id, expectedRevision: note.revision, spaceId: to.id, folderId: null}, true);
      rememberNoteSpace(to.id, to.name); setSaved(previous => ({...previous, [key]: {...note, spaceId: to.id, space: to.name, revision: note.revision + 1}}));
    } catch (failure) {setHint(errorText(failure), () => void moveTo(key, to));}
  };
  const openMenu = (item: {key: string; text: string}, byLongPress = false) => {if (byLongPress) Native.haptic('longPress'); setMenu(item);};
  const images = view?.draft?.images ?? [];
  const plusActions = [
    {label: 'Фото', icon: 'image' as const, onPress: () => void chat.attachImage()},
    ...(screen.screenshot || screen.text ? [{label: 'Что на экране?', icon: 'eye' as const, selected: useScreen, onPress: () => setUseScreen(value => !value)}] : []),
  ];
  const menuActions = menu ? [
    {label: 'Поделиться', icon: 'share' as const, onPress: () => share(menu.text)},
    {label: 'Копировать', icon: 'copy' as const, onPress: () => copy(menu.text)},
    ...(spoken.available ? [{label: spoken.speaking ? 'Приостановить озвучку' : 'Озвучить', icon: (spoken.speaking ? 'pause' : 'volume') as IconName, onPress: spoken.toggle}] : []),
    ...(view && assistant.available() ? [{label: 'Режим разговора', icon: 'waveform' as IconName, onPress: () => setTimeout(openTalk, 280)}] : []),
    {label: saved[menu.key] ? `Сохранено в «${saved[menu.key].space}»` : 'Сохранить в заметки', icon: 'notebook-pen' as const, selected: !!saved[menu.key], onPress: () => void save(menu.key, menu.text)},
  ] : [];

  const orbMode: OrbMode = listening ? 'listen' : live || sending || processing ? 'think' : spoken.speaking ? 'speak' : 'idle';
  const status = listening ? 'Слушаю…' : processing ? 'Распознаю…' : sending ? 'Отправляю…' : live ? (thinking?.steps || 'Думаю…') : spoken.preparing ? 'Готовлю голос…' : spoken.speaking ? 'Говорю…' : hint ? 'Не получилось' : hasTurns ? 'Готов' : 'Чем помочь?';

  // Keyed so it stays mounted when the sheet switches layout (idle → listening): a hold-to-talk press must survive to its release.
  const footer = <View key="footer" style={s.footer}>
    <IconButton name="plus" label="Добавить" size={38} color={palette.muted} onPress={() => setPlus(true)}/>
    {typing
      ? <View style={s.inputPill}><TextInput value={text} onChangeText={value => {spoken.stop(); setCursor(undefined); setText(value);}} selection={cursor} onSelectionChange={() => setCursor(undefined)} autoFocus placeholder="Сообщение" placeholderTextColor={palette.subtle} selectionColor={palette.accent} style={s.input} multiline maxLength={4000} editable={!!view} accessibilityLabel="Сообщение для Gora" onSubmitEditing={() => void send(text)}/></View>
      : <Pressable accessibilityRole="button" accessibilityLabel={listening ? (holding ? 'Отпустите, чтобы отправить' : 'Остановить запись') : 'Нажмите, чтобы говорить'} accessibilityHint="Удерживайте, чтобы говорить пока держите" disabled={!view || processing} onPress={listen} onLongPress={holdStart} onPressOut={holdEnd} delayLongPress={280} style={({pressed}) => [s.talk, listening && s.talkLive, pressed && {opacity: .8}]}>
        <Icon name="mic" size={18} color={listening ? palette.accent : palette.muted}/>
        <Text style={[s.talkText, listening && {color: palette.accentInk}]} numberOfLines={1}>{holding ? 'Говорите — отпустите, чтобы отправить' : listening ? (text || 'Слушаю — нажмите, чтобы остановить') : processing ? 'Распознаю…' : 'Нажмите и говорите'}</Text>
      </Pressable>}
    {typing && text.trim()
      ? <Pressable accessibilityRole="button" accessibilityLabel="Отправить" disabled={sending || !view} onPress={() => void send(text)} style={[s.send, (sending || !view) && {opacity: .5}]}>{sending ? <ActivityIndicator color="#FFFFFF" size="small"/> : <Icon name="send" size={17} color="#FFFFFF"/>}</Pressable>
      : <IconButton name={typing ? 'mic' : 'keyboard'} label={typing ? 'Говорить голосом' : 'Написать текстом'} size={38} color={palette.muted} onPress={typing ? listen : toggleTyping}/>}
  </View>;

  const fixes = typing && recognised && text.trim() && text !== recognised ? <View style={s.fixes}><CorrectionChips recognised={recognised} edited={text}/></View> : null;
  const attachments = (images.length || useScreen) ? <View style={s.attach}>
    {useScreen ? <Pressable accessibilityRole="button" accessibilityLabel="Убрать снимок экрана" onPress={() => setUseScreen(false)} style={s.attachChip}><Icon name="eye" size={14} color={palette.accent}/><Text style={s.attachText}>Экран приложен</Text><Icon name="close" size={13} color={palette.muted}/></Pressable> : null}
    {images.map(image => <Pressable key={image.sha256} accessibilityRole="button" accessibilityLabel={`Убрать ${image.name}`} onPress={() => void chat.removeImage(image.sha256)} style={s.attachChip}><Icon name="image" size={14} color={palette.accent}/><Text style={[s.attachText, {maxWidth: 120}]} numberOfLines={1}>{image.name}</Text><Icon name="close" size={13} color={palette.muted}/></Pressable>)}
  </View> : null;
  const problem = hint ? <View style={s.hintBox} accessibilityLiveRegion="polite"><Text style={s.hintText}>{hint}</Text>{!listening && problemState?.retry ? <Pressable accessibilityRole="button" accessibilityLabel="Повторить" hitSlop={8} onPress={problemState.retry} style={s.hintAction}><Text style={s.retry}>Повторить</Text></Pressable> : null}</View> : null;

  const sheets = <>
    <ActionSheet visible={plus} onClose={() => setPlus(false)} title={screen.screenshot || screen.text ? 'Экран уйдёт с вопросом только по вашему выбору' : undefined} actions={plusActions}/>
    <ActionSheet visible={!!menu} onClose={() => setMenu(null)} title="Ответ" actions={menuActions}/>
    <ActionSheet visible={!!moving} onClose={() => setMoving(null)} title="Сохранить в…" actions={spaces.map(item => ({label: item.name, icon: 'notebook-pen' as const, selected: moving ? saved[moving]?.spaceId === item.id : false, onPress: () => void moveTo(moving!, item)}))}/>
    <DeviceConfirmSheet confirm={chat.deviceConfirm}/>
    {talk && view ? <Modal visible animationType="fade" statusBarTranslucent onRequestClose={closeTalk}><VoiceMode view={view} send={value => send(value, true)} spoken={spoken} onClose={closeTalk}
      onLesson={(subChatId, language) => {closeTalk(); setLesson({subChatId, language});}}/></Modal> : null}
    {lesson ? <Modal visible animationType="fade" statusBarTranslucent onRequestClose={() => setLesson(null)}><LessonVoice subChatId={lesson.subChatId} language={lesson.language} onClose={() => setLesson(null)}/></Modal> : null}
  </>;
  const headerActions = <View style={s.headerActions}>
    <IconButton name="external" label="Открыть в Gora" size={44} color={palette.muted} onPress={() => void assistant.openGora('hub')}/>
    <IconButton name="close" label="Закрыть" size={44} color={palette.muted} onPress={close}/>
  </View>;

  if (mode === 'idle') return <View>
    <View style={s.handle}/>
    <Header status={status} live={orbMode === 'think'}>{headerActions}</Header>
    {!typing ? <View style={s.chips}>{QUICK.filter(item => !item.talk || (view && assistant.available())).map(item => <Chip key={item.label} label={item.label} icon={item.icon} onPress={() => item.talk ? openTalk() : item.send ? void send(item.send) : startTyping(item.prefill)}/>)}</View> : null}
    {problem}{fixes}{attachments}{footer}{sheets}
  </View>;

  if (mode === 'listen') return <View>
    <View style={s.handle}/>
    <Header status={status} mark={false}>{headerActions}</Header>
    <Pressable accessibilityRole="button" accessibilityLabel={listening ? 'Остановить запись' : 'Распознаю'} disabled={!listening} onPress={listen} style={s.stage}>
      <GoraOrb mode={orbMode} level={level} size={84}/>
      <Text style={[s.heard, !text && {color: palette.subtle}]} accessibilityLiveRegion="polite">{text || (processing ? 'Секунду…' : 'Говорите — я слушаю')}</Text>
    </Pressable>
    {problem}{fixes}{footer}{sheets}
  </View>;

  const answers = items.filter(item => item.kind === 'answer');
  const chipsBefore = answers.length ? answers[answers.length - 1].key : null;
  const chipsBlock = chips.length ? <View style={s.cards}>{chips.map(chip => chip.card ? <DeviceCardView key={chip.id} card={chip.card}/> : <ActionChip key={chip.id} chip={chip}/>)}</View> : null;
  const lastIsUser = items.length > 0 && items[items.length - 1].kind === 'user';
  const strip = listening || processing || spoken.speaking;
  // flexShrink: the sheet has a max height — the feed scrolls, the header and the footer always stay visible.
  return <View style={{flexShrink: 1}}>
    <View style={s.handle}/>
    <Header status={status} live={orbMode === 'think'}>{headerActions}</Header>
    <ScrollView ref={scroll} style={s.feedBox} contentContainerStyle={s.feed} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} scrollEventThrottle={32}
      onScroll={event => {scrollY.current = event.nativeEvent.contentOffset.y;}} onContentSizeChange={() => scroll.current?.scrollToEnd({animated: true})}>
      {items.map(item => item.kind === 'user'
        ? <View key={item.key} style={s.userRow}>{item.note ? <Text style={s.userNote}>{item.note}</Text> : null}<Text style={[s.user, item.pending && {opacity: .7}]} selectable>{item.text}</Text></View>
        : <View key={item.key} style={s.answerRow}>
          <View style={s.answer}>
            {chipsBefore === item.key ? chipsBlock : null}
            {item.live ? <View style={s.trail}><ActivityIndicator size="small" color={palette.accent}/><Text style={s.trailText} accessibilityLiveRegion="polite">{item.steps || 'Думаю…'}</Text></View> : null}
            {item.text ? <Pressable onLongPress={item.live ? undefined : () => openMenu(item, true)} delayLongPress={350} accessible={false}><AiMarkdown text={displayText(item.text)}/></Pressable> : null}
            {!item.live && item.text ? <View style={s.toolbar}>
              <Pressable accessibilityRole="button" accessibilityLabel="Ещё действия с ответом" hitSlop={8} onPress={() => openMenu(item)} style={s.tool}><Icon name="more" size={16} color={palette.subtle}/><Text style={s.toolText}>Ещё</Text></Pressable>
              {saved[item.key] ? <View style={s.tool}><Icon name="notebook-pen" size={14} color={palette.accent}/><Text style={[s.toolText, {color: palette.accent}]} numberOfLines={2}>{saveLine(saved[item.key])}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Открыть заметку" hitSlop={8} onPress={() => void assistant.openGora('spaces')}><Text style={s.toolLink}>Открыть</Text></Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel="Изменить пространство" hitSlop={8} onPress={() => setMoving(item.key)}><Text style={s.toolLink}>Изменить</Text></Pressable></View> : null}
            </View> : null}
          </View>
        </View>)}
      {!answers.length ? chipsBlock : null}
      {listening && text ? <View style={s.userRow}><Text style={[s.user, {opacity: .7}]} accessibilityLiveRegion="polite">{text}</Text></View> : null}
      {live && lastIsUser ? <View style={s.answerRow}><View style={s.trail}><ActivityIndicator size="small" color={palette.accent}/><Text style={s.trailText}>Думаю…</Text></View></View> : null}
    </ScrollView>
    {problem}
    {strip ? <Pressable accessibilityRole="button" accessibilityLabel={listening ? 'Остановить запись' : spoken.speaking ? 'Остановить озвучку' : 'Распознаю'} disabled={processing} onPress={listening ? listen : spoken.toggle} style={s.strip}>
      <GoraOrb mode={orbMode} level={listening ? level : spoken.level} size={36}/>
      <Text style={[s.stripText, !listening && !text && {color: palette.muted}]} numberOfLines={2} accessibilityLiveRegion="polite">{listening ? (text || 'Говорите — я слушаю') : processing ? 'Секунду…' : spoken.preparing ? 'Готовлю голос…' : 'Озвучиваю ответ'}</Text>
      <Icon name={spoken.speaking && !listening ? 'pause' : 'close'} size={18} color={palette.muted}/>
    </Pressable> : null}
    {fixes}
    {attachments}
    {footer}
    {sheets}
  </View>;
}

const s = StyleSheet.create({
  fill: {flex: 1},
  sheet: {position: 'absolute', left: 8, right: 8, bottom: 8, borderRadius: 24, backgroundColor: palette.surface, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line, ...shadow.raised},
  handle: {alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: palette.lineStrong, marginTop: 8},
  header: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 16, paddingRight: 8, paddingTop: 8, paddingBottom: 4, minHeight: 52},
  headerActions: {flexDirection: 'row', alignItems: 'center'},
  titles: {flex: 1, minWidth: 0},
  title: {fontSize: 17, lineHeight: 22, fontWeight: '600', letterSpacing: -.2, color: palette.ink},
  status: {fontSize: 12.5, lineHeight: 16, color: palette.muted},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, paddingTop: 6, paddingBottom: 4},
  stage: {alignItems: 'center', gap: 6, paddingTop: 6, paddingBottom: 8, paddingHorizontal: 20},
  heard: {fontSize: 19, lineHeight: 27, color: palette.ink, textAlign: 'center', minHeight: 54, paddingHorizontal: 8},
  feedBox: {flexGrow: 0, flexShrink: 1},
  feed: {paddingHorizontal: 16, paddingTop: 6, paddingBottom: 10, gap: 18},
  userRow: {alignItems: 'flex-end', gap: 4},
  userNote: {fontSize: 11.5, fontWeight: '600', color: palette.accent},
  user: {maxWidth: '86%', backgroundColor: palette.bubbleIn, color: palette.ink, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 18, borderBottomRightRadius: 6, fontSize: 15.5, lineHeight: 22, overflow: 'hidden'},
  answerRow: {flexDirection: 'row', alignItems: 'flex-start', gap: 10},
  answer: {flex: 1, gap: 10, minWidth: 0},
  trail: {flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', minHeight: 26},
  trailText: {flexShrink: 1, fontSize: 13.5, color: palette.muted},
  toolbar: {flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4},
  tool: {flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 4, paddingRight: 10},
  toolText: {fontSize: 12.5, color: palette.subtle},
  cards: {gap: 8},
  actionChip: {flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', maxWidth: '100%', paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.xl},
  actionChipText: {fontSize: 13.5, color: palette.ink, flexShrink: 1},
  hintBox: {flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, paddingHorizontal: 16, paddingBottom: 6},
  hintText: {fontSize: 14, lineHeight: 20, color: palette.ink, flexShrink: 1},
  hintAction: {minHeight: 44, justifyContent: 'center'},
  toolLink: {fontSize: 12.5, fontWeight: '600', color: palette.accent, paddingHorizontal: 4},
  retry: {fontSize: 13.5, fontWeight: '600', color: palette.accent, paddingLeft: 4},
  strip: {flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 12, marginBottom: 4, paddingLeft: 6, paddingRight: 14, paddingVertical: 4, borderRadius: radius.xl, backgroundColor: palette.tinted},
  stripText: {flex: 1, fontSize: 14.5, lineHeight: 19, color: palette.ink},
  footer: {flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingTop: 4, paddingBottom: 8, minHeight: 56},
  talk: {flex: 1, height: 42, borderRadius: radius.pill, backgroundColor: palette.tinted, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, paddingHorizontal: 14},
  talkLive: {backgroundColor: palette.accentSoft},
  talkText: {fontSize: 14.5, fontWeight: '500', color: palette.text, flexShrink: 1},
  inputPill: {flex: 1, minHeight: 42, maxHeight: 128, borderRadius: 21, backgroundColor: palette.tinted, paddingHorizontal: 14, justifyContent: 'center'},
  input: {color: palette.ink, fontSize: 15.5, lineHeight: 21, paddingVertical: 9, paddingHorizontal: 0},
  send: {width: 38, height: 38, borderRadius: 19, backgroundColor: palette.accent, alignItems: 'center', justifyContent: 'center'},
  attach: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 14, paddingBottom: 4},
  fixes: {paddingLeft: 14, paddingBottom: 4},
  attachChip: {flexDirection: 'row', alignItems: 'center', gap: 6, height: 30, paddingHorizontal: 10, borderRadius: 15, backgroundColor: palette.accentSoft},
  attachText: {fontSize: 12.5, fontWeight: '500', color: palette.accentInk},
  connect: {paddingBottom: 12},
  connectBody: {paddingHorizontal: 16, paddingTop: 4, gap: 10},
  connectActions: {gap: 8, paddingTop: 4},
  note: {fontSize: 15, lineHeight: 21, color: palette.text, paddingVertical: 4},
  lockedHint: {fontSize: 13.5, lineHeight: 19, color: palette.muted, paddingVertical: 4},
});
