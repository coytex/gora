import React, {useEffect, useMemo, useState} from 'react';
import {RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette, space, type} from '../../theme';
import {Button, HairRow, Notice, Pill, ResourceView, ScreenHeader, ui, useConfirm, useToast} from '../../ui';
import {LockedNote} from '../../components/NoAccess';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {SectionLabel} from '../../components/Rows';
import {SwitchRow} from '../settings/kit';
import {ChatScreen} from '../chat/ChatScreens';
import {RUN_REASON_TEXT, RUN_STATUS_TEXT, automationsApi, chipOf, detailItem, durationLine, engineLine, nextLine, pastLine, runNowProblem, targetLine, toAutomation, toRuns, triggerLine, writeFailure, type Automation, type AutomationRun, type RunStatus} from '../../gora/automations';

const RUN_TONE: Record<RunStatus, 'accent' | 'success' | 'danger' | 'neutral'> = {running: 'accent', done: 'success', failed: 'danger', cancelled: 'neutral'};
export const CAPPED_TEXT = 'Автоматизация остановилась сама: запусков за сутки стало слишком много. Проверьте, не запускает ли она сама себя, и включите её снова.';
export const WEBHOOK_TEXT = 'Адрес для запросов создаётся и меняется на компьютере.';

/** One run of the history: the status word, when and how long, and the first line of the answer; a tap opens the chat. */
export function RunRow({run, timeZone, now, first, onOpen}: {run: AutomationRun; timeZone: string; now: number; first?: boolean; onOpen?: () => void}) {
  const when = [pastLine(run.startedAt, now, timeZone), durationLine(run.durationMs), run.reason === 'manual' || run.reason === 'catchup' ? RUN_REASON_TEXT[run.reason] : ''].filter(Boolean).join(' · ');
  return <HairRow first={first} title={when} line={run.result ?? undefined} lines={2} lineLines={2} chevron={!!(onOpen && run.chatId)} onPress={onOpen && run.chatId ? onOpen : undefined}
    trailing={<Pill label={RUN_STATUS_TEXT[run.status]} tone={RUN_TONE[run.status]}/>}/>;
}

export type DetailViewProps = {
  item: Automation; runs: readonly AutomationRun[] | null; now: number; canWrite: boolean;
  /** the switch while a write is on its way (shown at the value it is going to) */
  active: boolean; busy: boolean; starting: boolean;
  onToggle: (on: boolean) => void; onRunNow: () => void; onDelete: () => void; onOpenRun: (run: AutomationRun) => void;
};
/** The page's content without data loading: schedule in words, the switch, «Запустить сейчас», history, delete. */
export function AutomationDetailView({item, runs, now, canWrite, active, busy, starting, onToggle, onRunNow, onDelete, onOpenRun}: DetailViewProps) {
  const chip = chipOf(item);
  return <View>
    <View style={s.hero}>
      <Text style={s.when}>{triggerLine(item.trigger)}</Text>
      <Text style={s.next}>{nextLine(item, now)}</Text>
      {chip ? <View style={s.chip}><Pill label={chip.label} tone={chip.tone}/></View> : null}
    </View>
    {item.pausedReason ? <View style={s.notice}><Notice tone="warning" text={CAPPED_TEXT}/></View> : null}
    {!canWrite ? <LockedNote text="Автоматизации меняет владелец"/> : null}
    {canWrite ? <>
      <SwitchRow first icon="power" title="Включена" line={active ? 'Запускается сама' : 'Не запускается'} value={active} disabled={busy} onChange={onToggle}/>
      <View style={s.run}><Button title="Запустить сейчас" variant="secondary" icon="play" loading={starting} disabled={item.running || starting} onPress={onRunNow}/></View>
    </> : null}
    <SectionLabel title="Как работает"/>
    <HairRow first icon="folder" title="Где" line={targetLine(item)} lines={2} lineLines={2}/>
    <HairRow icon="cpu" title="Модель" line={engineLine(item)} lines={2} lineLines={2}/>
    {item.trigger.kind === 'webhook' ? <HairRow icon="link" title="Адрес для запросов" line={item.webhook?.set ? `Заканчивается на …${item.webhook.hint ?? ''}. ${WEBHOOK_TEXT}` : `Адрес не создан. ${WEBHOOK_TEXT}`} lines={2} lineLines={3}/> : null}
    {item.prompt ? <HairRow icon="file-text" title="Задание" line={item.prompt} lines={1} lineLines={4}/> : null}
    <SectionLabel title="Запуски" count={runs?.length}/>
    {runs === null ? <Text style={s.muted}>Загрузка…</Text> : runs.length === 0 ? <Text style={s.muted}>Запусков ещё не было.</Text>
      : runs.map((run, at) => <RunRow key={run.id} run={run} timeZone={item.timeZone} now={now} first={at === 0} onOpen={() => onOpenRun(run)}/>)}
    {canWrite ? <View style={s.del}><HairRow first icon="trash" title="Удалить автоматизацию" danger onPress={onDelete}/></View> : null}
  </View>;
}

/** Страница автоматизации: loads it and its runs, pause/resume, run now, open a result, delete behind a confirm. */
export function AutomationDetail({automationId, initial}: {automationId: string; initial?: Automation}) {
  return <ServiceGate area="chats" section="Автоматизации"><Body automationId={automationId} initial={initial}/></ServiceGate>;
}
function Body({automationId, initial}: {automationId: string; initial?: Automation}) {
  const nav = useNav(), toast = useToast(), confirm = useConfirm(), screenActive = useScreenActive(), canWrite = useCanWrite('chats');
  const one = useResource<unknown>(rpcPath('automations.get', {id: automationId}), {topics: ['automations'], poll: 15000, active: screenActive, cache: false});
  const history = useResource<unknown>(rpcPath('automations.runs', {id: automationId, limit: 20}), {topics: ['automations'], poll: 15000, active: screenActive, cache: false});
  const item = useMemo(() => detailItem(toAutomation(one.data), initial, one.loading, one.error), [one.data, initial, one.loading, one.error]);
  const runs = useMemo(() => history.data === null ? null : toRuns(history.data), [history.data]);
  const [on, setOn] = useState<boolean | null>(null), [busy, setBusy] = useState(false), [starting, setStarting] = useState(false);
  useEffect(() => {setOn(null);}, [item?.status]);
  const refresh = () => {invalidate('automations'); void one.reload(); void history.reload();};
  const toggle = async (next: boolean) => {
    setOn(next); setBusy(true);
    const result = await automationsApi.setStatus(automationId, next ? 'active' : 'paused');
    setBusy(false);
    if (!result.ok) {setOn(null); toast.show(result.missing ? 'Сервер ещё не умеет это' : writeFailure(result.error), 'error'); return;}
    toast.show(next ? 'Автоматизация включена' : 'Автоматизация на паузе', 'success'); refresh();
  };
  const runNow = async () => {
    setStarting(true);
    const result = await automationsApi.runNow(automationId);
    setStarting(false);
    if (!result.ok) {toast.show(result.missing ? 'Сервер ещё не умеет это' : writeFailure(result.error), 'error'); return;}
    const problem = runNowProblem(result.value);
    if (problem) {toast.show(problem, 'error'); refresh(); return;}
    toast.show('Запущено', 'success'); refresh();
  };
  const remove = () => confirm.ask({title: `Удалить «${item?.name ?? 'автоматизацию'}»?`, text: 'История запусков тоже удалится. Чаты с результатами останутся.', confirm: 'Удалить', danger: true, onConfirm: () => void (async () => {
    const result = await automationsApi.remove(automationId);
    if (!result.ok) {toast.show(result.missing ? 'Сервер ещё не умеет это' : writeFailure(result.error), 'error'); return;}
    invalidate('automations'); toast.show('Автоматизация удалена', 'success'); nav.pop();
  })()});
  const openRun = (run: AutomationRun) => {if (run.chatId) nav.push(<ChatScreen chatId={run.chatId} subChatId={run.subChatId} title={item?.name ?? 'Автоматизация'}/>);};
  const loading = {...one, data: item === null ? null : item};
  return <View style={ui.screen}>
    <ScreenHeader title={item?.name ?? 'Автоматизация'} back={nav.pop}/>
    <ResourceView res={loading} what="автоматизацию" section="Автоматизации" onBack={nav.pop} fill>
      {value => <ScrollView contentContainerStyle={s.pad} refreshControl={<RefreshControl refreshing={one.refreshing} onRefresh={refresh} colors={[palette.accent]}/>}>
        <AutomationDetailView item={value} runs={runs} now={Date.now()} canWrite={canWrite} active={on ?? value.status === 'active'} busy={busy} starting={starting}
          onToggle={next => void toggle(next)} onRunNow={() => void runNow()} onDelete={remove} onOpenRun={openRun}/>
      </ScrollView>}
    </ResourceView>
    {confirm.sheet}
  </View>;
}
const s = StyleSheet.create({
  pad: {paddingBottom: 40}, hero: {paddingHorizontal: space.lg, paddingTop: space.sm, paddingBottom: space.md, gap: 4},
  when: {...type.title, color: palette.ink}, next: {...type.body, color: palette.muted}, chip: {flexDirection: 'row', marginTop: 4}, notice: {paddingHorizontal: space.lg, paddingBottom: space.sm},
  run: {paddingHorizontal: space.lg, paddingVertical: space.md}, muted: {...type.subhead, color: palette.muted, paddingHorizontal: space.lg, paddingVertical: space.sm}, del: {marginTop: space.xl},
});
