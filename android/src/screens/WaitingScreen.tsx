import React, {useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {Animated, AppState, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {useResource} from '../api';
import {rpcPath} from '../native';
import {useNav, useScreenActive} from '../nav';
import {useTabs} from '../tabs';
import {palette} from '../theme';
import {Button, Icon, LockedNote, NoAccess, Notice, RefreshFailed, ScreenHeader, ui, useConfirm, useToast} from '../ui';
import {SlidingChips} from '../components/SlidingChips';
import {tween} from '../motion';
import {recheckAccess, useDeviceAccess} from '../gora/device-access';
import {writeFailureText} from '../gora/write-error';
import {ROLE_WRITE_DENIED} from '../components/NoAccess';
import {serverHas} from '../gora/capabilities';
import {CardSkeleton} from '../components/Skeleton';
import {ResultCard, useDecision} from '../components/ResultCard';
import {notifications} from '../gora/device';
import {
  WAITING_TOPIC, blocksLine, cleanName, homeLine, isDecision, sortNewest,
  useWaitingEvents, waitingApi, waitingPoll, plural, type WaitingItem, type WaitingList, type WaitingQuestionItem, type WaitingResult,
} from '../gora/waiting';
import {waitingNative} from '../gora/waiting-native';
import {WaitingShare} from '../gora/waiting-share';

/** How long the one-line «Ответ отправлен агенту» stays before it fades (126 ms). */
export const GONE_MS = 2600;
type Gone = {id: string; title: string; text: string};
export const ALL_PROJECTS = 'all';
export const EMPTY_TEXT = 'Ничего не ждёт';
export const ELSEWHERE_TEXT = 'Уже решено на другом устройстве';

/** The project chips: «Все» and the projects that have something to decide; shown from two projects, or when the page is opened for one. */
export function projectChips(items: ReadonlyArray<Pick<WaitingItem, 'projectId' | 'projectName'>>): {value: string; label: string}[] {
  const seen = new Map<string, string>();
  for (const item of items) if (!seen.has(item.projectId)) seen.set(item.projectId, item.projectName);
  return seen.size < 2 ? [] : [{value: ALL_PROJECTS, label: 'Все'}, ...[...seen].map(([value, label]) => ({value, label}))];
}

/** The list Главная's «Решения агентов» row and the screen share: refreshed on open, on pull, live via `waiting.onChange`, polled while the stream is down. */
export function useWaitingList(active: boolean) {
  const live = useWaitingEvents(active);
  return useResource<WaitingList>(rpcPath('waiting.list'), {active, topics: [WAITING_TOPIC], poll: waitingPoll(live), cache: false});
}

export function WaitingScreen({projectId}: {projectId?: string} = {}) {
  const nav = useNav(), active = useScreenActive(), confirm = useConfirm(), toast = useToast(), access = useDeviceAccess();
  const readable = access.canRead('projects'), canDecide = access.canWrite('projects');
  const shared = useContext(WaitingShare), own = useWaitingList(!shared && active && readable), res = shared ?? own;
  const [gone, setGone] = useState<Gone[]>([]), [chip, setChip] = useState(projectId ?? ALL_PROJECTS);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  // Once, when the owner first looks at the list: make sure decisions can reach the lock screen (Android 13+ asks, others just report).
  useEffect(() => {
    if (!active) return;
    void notifications.status().then(status => {if (!status.notifications) return waitingNative.requestNotifications();}).catch(() => {});
  }, [active]);
  const reload = useCallback(() => {void res.reload();}, [res]);
  // «Проверить снова» (C55) re-reads the role and then the page itself, so a raised role opens it without closing and reopening.
  const recheck = useCallback(async () => {await recheckAccess(); await res.reload();}, [res]);
  const done = useCallback((id: string, title: string, text: string) => {
    setGone(previous => [{id, title, text}, ...previous.filter(item => item.id !== id)]);
    timers.current.push(setTimeout(() => setGone(previous => previous.filter(item => item.id !== id)), GONE_MS));
    reload();
  }, [reload]);
  const list = res.data;
  const decisions = useMemo(() => (list ? sortNewest(list.items).filter(isDecision) : []), [list]);
  // A block the owner was typing in, decided somewhere else (the desktop, another phone): it stays, grey, with one line, and its text can be copied.
  const drafts = useRef(new Map<string, string>()), known = useRef(new Map<string, WaitingQuestionItem>());
  const [elsewhere, setElsewhere] = useState<WaitingQuestionItem[]>([]);
  useEffect(() => {
    const now = new Set(decisions.map(item => item.id));
    const lost = [...known.current.values()].filter(item => !now.has(item.id) && !!drafts.current.get(item.id)?.trim() && !gone.some(entry => entry.id === item.id));
    for (const item of lost) {known.current.delete(item.id); drafts.current.delete(item.id);}
    for (const item of decisions) if (item.kind === 'question') known.current.set(item.id, item);
    if (lost.length) setElsewhere(previous => [...previous, ...lost.filter(item => !previous.some(entry => entry.id === item.id))]);
  }, [decisions, gone]);
  const chips = projectChips(decisions), selected = chips.some(item => item.value === chip) ? chip : ALL_PROJECTS;
  const items = selected === ALL_PROJECTS ? decisions : decisions.filter(item => item.projectId === selected);
  const shownGone = gone.filter(entry => !items.some(item => item.id === entry.id));
  // Questions first and, last, finished work (the result cards)
  const questions = items.filter((item): item is WaitingQuestionItem => item.kind === 'question');
  const results = items.filter((item): item is WaitingResult => item.kind === 'result');
  const waitingResults = results.filter(item => item.state === 'waiting');
  const hide = async (ids: string[]) => {
    try {
      const outcome = await waitingApi.hideResults(ids);
      if (!outcome.ok) {toast.show(outcome.text, 'error'); return;}
      const undo = serverHas('waiting.unhideResults') ? {label: 'Отменить', duration: 6000, onPress: () => void (async () => {
        try {const back = await waitingApi.unhideResults(ids); toast.show(back.ok ? 'Возвращено' : back.text, back.ok ? 'info' : 'error');} catch (failure) {toast.show(writeFailureText(failure), 'error');}
        reload();
      })()} : undefined;
      toast.show(`Скрыто ${ids.length}`, 'info', undo);
    } catch (failure) {toast.show(writeFailureText(failure), 'error');}
    reload();
  };
  // At once with «Отменить» when the server can take it back (S-A2); on a server that cannot, one question with the verb on the button.
  const hideOld = () => {
    const ids = waitingResults.map(item => item.id);
    if (!ids.length) return;
    void waitingApi.probeUnhide().then(canUndo => {
      if (canUndo) void hide(ids);
      else confirm.ask({title: 'Скрыть старые результаты?', text: `${ids.length} ${plural(ids.length, 'результат уйдёт', 'результата уйдут', 'результатов уйдут')} из списка без «Принять» и «Отклонить». Изменения останутся в своих чатах.`, confirm: 'Скрыть', onConfirm: () => void hide(ids)});
    });
  };
  const empty = !!list && !items.length && !shownGone.length && !elsewhere.length;
  const subtitle = list ? homeLine({...list, items: items}) : undefined;
  return <View style={ui.screen}>
    <ScreenHeader back={nav.pop} title="Ждёт вас" subtitle={subtitle || undefined}
      action={waitingResults.length && canDecide ? <Button title="Скрыть старые" variant="ghost" size="sm" onPress={hideOld}/> : undefined}/>
    {!readable ? <NoAccess info={res.forbidden ?? null} area="projects" section="Ждёт вас" onBack={nav.pop} onRecheck={recheck}/> : res.forbidden ? <NoAccess info={res.forbidden} section="Ждёт вас" onBack={nav.pop} onRecheck={recheck}/> :
    <ScrollView contentContainerStyle={w.content} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={reload} colors={[palette.accent]}/>}>
      {chips.length ? <View style={w.chips}><SlidingChips options={chips} value={selected} onChange={setChip}/></View> : null}
      {res.loading && !list ? <CardSkeleton count={2} height={120}/> : null}
      {res.error && !list ? <Notice tone="warning" text={res.error} action={<Button title="Повторить" size="sm" variant="secondary" onPress={reload}/>}/> : null}
      {res.error && list ? <RefreshFailed onRetry={reload}/> : null}
      {list && list.blocked > 0 && !items.some(item => item.blocks > 0) ? <Notice tone="warning" text={blocksLine(list.blocked)}/> : null}
      {!canDecide && list ? <LockedNote/> : null}
      {shownGone.map(entry => <GoneRow key={entry.id} text={entry.text}/>)}
      {questions.map(item => <QuestionBlock key={item.id} item={item} canDecide={canDecide} reload={reload} done={done} onDraft={text => drafts.current.set(item.id, text)}/>)}
      {elsewhere.map(item => <View key={item.id} accessibilityLabel={ELSEWHERE_TEXT} style={[w.block, w.grey]}>
        <Text style={w.project} numberOfLines={1}>{item.projectName} · {cleanName(item.chatName)}</Text>
        <Text style={w.summary} selectable>{item.what}</Text>
        <Text style={w.muted}>{ELSEWHERE_TEXT}</Text>
      </View>)}
      {results.map(item => <ResultCard key={item.id} item={item} reload={reload} confirm={confirm.ask}/>)}
      {empty ? <Text style={w.quiet}>{EMPTY_TEXT}</Text> : null}
    </ScrollView>}
    {confirm.sheet}
  </View>;
}

/** «Ответ отправлен агенту»: the block folds into one line that stays 2.6 s and fades in 126 ms. */
function GoneRow({text}: {text: string}) {
  const fade = useRef(new Animated.Value(1)).current;
  useEffect(() => {const timer = setTimeout(() => tween(fade, 0, 'toastExit', {kind: 'opacity'}).start(), Math.max(0, GONE_MS - 130)); return () => clearTimeout(timer);}, [fade]);
  return <Animated.View accessibilityLiveRegion="polite" style={[w.gone, {opacity: fade}]}><Icon name="check-circle" size={18} color={palette.success}/><Text style={w.title}>{text}</Text></Animated.View>;
}

/** A question of an agent: the project and the chat, the question (selectable), where and what is there now, the answer field and two words. */
function QuestionBlock({item, canDecide, reload, done, onDraft}: {item: WaitingQuestionItem; canDecide: boolean; reload: () => void; done: (id: string, title: string, text: string) => void; onDraft: (text: string) => void}) {
  const {busy, note, run} = useDecision(reload);
  const [value, setValue] = useState('');
  const sub = blocksLine(item.blocks);
  const type = (text: string) => {setValue(text); onDraft(text);};
  const answer = () => void run('answer', () => waitingApi.answer(item.id, value), () => done(item.id, item.projectName, 'Ответ отправлен агенту'), 'Ответ отправлен агенту');
  const later = () => void run('stub', () => waitingApi.stubNeed(item.id), () => done(item.id, item.projectName, 'Агент возьмёт временное значение'), 'Агент возьмёт временное значение');
  return <View style={w.block} accessibilityLabel={`Вопрос по проекту ${item.projectName}`}>
    <Text style={w.project} numberOfLines={2}>{item.projectName} · {cleanName(item.chatName)}</Text>
    <Text style={w.summary} selectable>{item.what}</Text>
    {item.where ? <Text style={w.muted}>Где: {item.where}</Text> : null}
    {item.placeholder ? <Text style={w.muted}>Сейчас там: {item.placeholder}</Text> : null}
    <>
      <TextInput accessibilityLabel="Ваш ответ" editable={canDecide} value={value} onChangeText={type} placeholder="Ваш ответ" placeholderTextColor={palette.subtle} selectionColor={palette.accent} style={[ui.input, w.input]} returnKeyType="send" onSubmitEditing={() => value.trim() && !busy && answer()}/>
      {sub ? <Text style={w.blocks}>{sub}</Text> : null}
      {note ? <Text style={[w.note, note.tone === 'error' && {color: palette.danger}, note.tone === 'success' && {color: palette.success}]} accessibilityLiveRegion="polite">{note.text}</Text> : null}
      <View style={w.rowButtons}>
        <Button title="Ответить" disabled={!canDecide || !value.trim() || !!busy} loading={busy === 'answer'} onPress={answer}/>
        <Button title="Решу позже" variant="secondary" disabled={!canDecide || !!busy} loading={busy === 'stub'} onPress={later}/>
      </View>
      <Text style={w.muted}>Агент возьмёт временное значение, ответить можно позже</Text>
      {!canDecide ? <LockedNote text={ROLE_WRITE_DENIED}/> : null}
    </>
  </View>;
}

export const w = StyleSheet.create({
  content: {paddingHorizontal: 16, paddingTop: 4, paddingBottom: 48},
  chips: {paddingBottom: 8},
  block: {gap: 10, paddingVertical: 16, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  grey: {opacity: .6},
  gone: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingVertical: 8},
  title: {fontSize: 16, lineHeight: 21, fontWeight: '600', color: palette.ink},
  project: {fontSize: 12.5, lineHeight: 17, color: palette.muted},
  summary: {fontSize: 15, lineHeight: 21, color: palette.ink},
  muted: {fontSize: 13, lineHeight: 18, color: palette.muted},
  blocks: {fontSize: 13, lineHeight: 18, fontWeight: '600', color: palette.warning},
  note: {fontSize: 13.5, lineHeight: 19, color: palette.text},
  rowButtons: {flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap'},
  input: {minHeight: 44},
  quiet: {fontSize: 15, lineHeight: 22, color: palette.muted, paddingVertical: 12},
});
