import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {Pressable, RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {EnterRow} from '../../motion';
import {palette} from '../../theme';
import {EmptyState, ErrorState, NoAccess, OfflineState, ScreenHeader, ui, useConfirm, useToast} from '../../ui';
import {ResultCard} from '../../components/ResultCard';
import {HairRow, SectionLabel} from '../../components/Rows';
import {CardSkeleton} from '../../components/Skeleton';
import {PressableText} from '../../components/PressableText';
import {recheckAccess, useDeviceAccess} from '../../gora/device-access';
import {OFFLINE_CODES} from '../../gora/contracts/errors';
import {passportRowLine} from '../../gora/project-hub';
import {AUTO_APPLY_HINT, AUTO_APPLY_TITLE, hiddenText, olderThanDay, openQuestions, splitResults} from '../../gora/project-results';
import {autoApplyApi} from '../../gora/auto-apply';
import {SwitchRow} from '../settings/kit';
import {WAITING_TOPIC, cleanName, useWaitingEvents, waitingApi, waitingPoll} from '../../gora/waiting';
import {writeFailureText} from '../../gora/write-error';
import {serverHas} from '../../gora/capabilities';
import type {ResultFeed} from '../../gora/contracts';
import {PassportScreen} from './PassportScreen';

export const RESULTS_EMPTY = {title: 'Результатов нет', hint: 'Когда агент закончит работу над версией, она появится здесь.'};

/**
 * B24 «Результаты»: the versions the project's tasks made, to accept, reject or rework (the same block as «Ждёт вас» of Главная, `ResultCard`,
 * in its project form), the facts the agent made up, and below them the decided ones (collapsed; a rejected version can be brought back).
 * «Скрыть старые» takes the cards older than a day off the lists without deciding anything, with «Отменить» on a server that has the undo.
 */
export function ResultsScreen({projectId, name}: {projectId: string; name: string}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), confirm = useConfirm(), access = useDeviceAccess();
  const live = useWaitingEvents(active && access.canRead('projects'));
  const res = useResource<ResultFeed>(rpcPath('results.list', {projectId}), {active, topics: [WAITING_TOPIC, 'projects'], poll: waitingPoll(live), cache: false});
  const [open, setOpen] = useState(false);
  const canDecide = access.canWrite('projects');
  const view = useMemo(() => splitResults(res.data, name), [res.data, name]);
  const old = useMemo(() => olderThanDay(view.waiting), [view.waiting]);
  const questions = openQuestions(res.data).length;
  const reload = useCallback(() => {void res.reload(); invalidate(WAITING_TOPIC);}, [res]);
  useEffect(() => {void waitingApi.probeUnhide();}, []);
  // «Добавлять готовую работу в сайт сразу»: the feed says it; a server that does not know the procedure shows no switch.
  const [asked, setAsked] = useState<boolean | null>(null), [local, setLocal] = useState<boolean | null>(null), [savingAuto, setSavingAuto] = useState(false);
  const feedAuto = typeof res.data?.autoApply === 'boolean' ? res.data.autoApply : null;
  useEffect(() => {let alive = true; void autoApplyApi.get(projectId).then(on => {if (alive && on !== null) setAsked(on);}).catch(() => {}); return () => {alive = false;};}, [projectId]);
  useEffect(() => {setLocal(null);}, [feedAuto]);
  const autoOn = local ?? feedAuto ?? asked;
  const switchShown = autoOn !== null && serverHas('results.setAutoApply');
  const setAuto = async (next: boolean) => {
    if (savingAuto) return;
    setSavingAuto(true); setLocal(next);
    try {
      const result = await autoApplyApi.set(projectId, next);
      if (!result.ok) {setLocal(null); if (!result.missing) toast.show('Не получилось сохранить', 'error');} else setLocal(result.on);
    } catch (failure) {setLocal(null); toast.show(writeFailureText(failure), 'error');}
    finally {setSavingAuto(false);}
    reload();
  };
  const hideOld = async () => {
    const ids = old.map(card => card.id);
    if (!ids.length) return;
    const doHide = async () => {
      try {
        const outcome = await waitingApi.hideResults(ids);
        if (!outcome.ok) {toast.show(outcome.text, 'error'); return;}
        const undo = serverHas('waiting.unhideResults') ? {label: 'Отменить', duration: 6000, onPress: () => void (async () => {
          try {const back = await waitingApi.unhideResults(ids); if (!back.ok) toast.show(back.text, 'error');} catch (failure) {toast.show(writeFailureText(failure), 'error');}
          reload();
        })()} : undefined;
        toast.show(hiddenText(ids.length), 'info', undo); reload();
      } catch (failure) {toast.show(writeFailureText(failure), 'error');}
    };
    // Without the undo on the server the hide asks first, with the verb on the button.
    if (serverHas('waiting.unhideResults')) await doHide();
    else confirm.ask({title: 'Скрыть старые версии?', text: 'Они уйдут из списков; ничего не будет принято или отклонено.', confirm: 'Скрыть', onConfirm: () => void doHide()});
  };
  const restore = async (chatId: string) => {
    try {const outcome = await waitingApi.reopen(chatId); toast.show(outcome.ok ? 'Версия снова ждёт решения' : outcome.text, outcome.ok ? 'info' : 'error'); reload();}
    catch (failure) {toast.show(writeFailureText(failure), 'error');}
  };
  const refresh = async () => {await res.reload(); if (res.error && OFFLINE_CODES.includes(res.code ?? '')) toast.show('Нет связи', 'error');};
  const body = () => {
    if (res.forbidden) return <NoAccess info={res.forbidden} section="Результаты" onBack={nav.pop} onRecheck={async () => {await recheckAccess(); await res.reload();}}/>;
    if (!res.data) {
      if (res.loading && !res.error) return <View style={s.pad}><CardSkeleton count={2} height={180}/></View>;
      if (res.error) return res.code && OFFLINE_CODES.includes(res.code) ? <OfflineState onRetry={reload}/> : <ErrorState what="результаты" detail={res.error} onRetry={reload}/>;
    }
    return <>
      {switchShown ? <SwitchRow first icon="check" title={AUTO_APPLY_TITLE} line={AUTO_APPLY_HINT} value={autoOn === true} disabled={!canDecide || savingAuto} onChange={next => void setAuto(next)}/> : null}
      <HairRow first={!switchShown} icon="id-card" title="Паспорт проекта" line={passportRowLine(questions)} chevron onPress={() => nav.push(<PassportScreen projectId={projectId} name={name}/>)}/>
      {view.waiting.length ? <SectionLabel title="Ждут решения" count={view.waiting.length}/> : null}
      {view.waiting.map((card, index) => <EnterRow key={card.id} scope={`results:${projectId}`} itemKey={card.id} index={index}><View style={s.card}><ResultCard variant="project" item={card} reload={reload} confirm={confirm.ask}/></View></EnterRow>)}
      {!view.waiting.length && !view.any ? <EmptyState icon="layers" title={RESULTS_EMPTY.title} hint={RESULTS_EMPTY.hint}/> : null}
      {view.decided.length ? <View>
        <SectionLabel title="Решённые" count={view.decided.length} right={<PressableText label={open ? 'Скрыть' : 'Показать'} onPress={() => setOpen(value => !value)}/>}/>
        {open ? view.decided.map(({card, accepted, item}, index) => card.applied || card.undoneAt ? <View key={card.id} style={s.card}><ResultCard variant="project" item={item} reload={reload} confirm={confirm.ask}/></View> : <HairRow key={card.id} first={index === 0} title={cleanName(card.chatName)} line={accepted ? 'Принято' : 'Отклонено'} lines={2}
          trailing={!accepted && serverHas('previewVersion.reopen') && canDecide ? <PressableText label="Вернуть" accessibilityLabel={`Вернуть: ${cleanName(card.chatName)}`} onPress={() => void restore(card.chatId)}/> : undefined}/>) : null}
      </View> : null}
    </>;
  };
  return <View style={ui.screen}>
    <ScreenHeader title="Результаты" subtitle={name} back={nav.pop} action={old.length && canDecide ? <PressableText label="Скрыть старые" onPress={() => void hideOld()}/> : undefined}/>
    <ScrollView style={s.fill} contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={res.refreshing} onRefresh={() => void refresh()} colors={[palette.accent]} tintColor={palette.accent}/>}>
      {res.error && res.data ? <View accessibilityRole="alert" style={s.thin}><Text style={s.thinText}>Не удалось обновить</Text><Pressable accessibilityRole="button" accessibilityLabel="Повторить" hitSlop={8} onPress={reload} style={s.thinAction}><Text style={s.thinLink}>Повторить</Text></Pressable></View> : null}
      {body()}
    </ScrollView>
    {confirm.sheet}
  </View>;
}

const s = StyleSheet.create({
  fill: {flex: 1}, content: {paddingBottom: 48}, pad: {paddingHorizontal: 16, paddingTop: 12}, card: {paddingHorizontal: 16},
  thin: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 36, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  thinText: {flex: 1, fontSize: 13, lineHeight: 18, color: palette.muted}, thinAction: {minHeight: 44, justifyContent: 'center'}, thinLink: {fontSize: 13, fontWeight: '600', color: palette.accent},
});
