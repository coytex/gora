import React, {useCallback, useMemo, useState} from 'react';
import {RefreshControl, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {useResource} from '../../api';
import {rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {Button, ErrorState, LinkButton, LockedNote, NoAccess, OfflineState, ScreenHeader, StateView, ui, useToast} from '../../ui';
import {AiMarkdown} from '../../components/AiMarkdown';
import {SkeletonBlock} from '../../components/Skeleton';
import {recheckAccess, useDeviceAccess} from '../../gora/device-access';
import {OFFLINE_CODES} from '../../gora/contracts/errors';
import {approvePlan, changePlan} from '../../gora/plan-actions';
import {extractPlan, planAnswered, planSlice} from '../../gora/project-hub';
import {writeFailureText} from '../../gora/write-error';

export const PLAN_BUILT_TOAST = 'Собираю по плану';
export const PLAN_NONE = {title: 'Плана нет', text: 'План появится, когда агент его составит.'};
export const PLAN_DONE_LINE = 'План собран';
export const PLAN_PAGE_BYTES = 4 * 1024 * 1024;
const LOADING_WIDTHS = ['92%', '78%', '100%', '64%', '88%', '70%'] as const;

/**
 * B19 «План»: the plan of an agent read to the end, and below it, while it waits for the owner, «Собрать по плану» and «Изменить». The text is
 * the plan of the sub-chat `subChatId` (several plans may wait). A plan already answered shows «План собран» and no buttons; a phone that only
 * reads shows «Решения принимает владелец». `subagents.activePlans` has no project filter, so the runs of a plan are not listed here.
 */
export function PlanScreen({name, chatId, subChatId, onBuilt}: {projectId?: string; name: string; chatId: string; subChatId: string; onBuilt?: () => void}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), access = useDeviceAccess(), canDecide = access.canWrite('chats');
  // the last page of the transcript (whole messages up to 4 MB), never the whole chat: a long plan chat would not fit one frame
  const sub = useResource<{messages: unknown}>(rpcPath('chats.getSubChatMessagesPage', {id: subChatId, limit: 40, maxBytes: PLAN_PAGE_BYTES}), {active, topics: ['tasks'], cache: false});
  const plan = useMemo(() => extractPlan(sub.data?.messages), [sub.data]);
  const answered = useMemo(() => planAnswered(sub.data?.messages), [sub.data]);
  const [parts, setParts] = useState(1), [editing, setEditing] = useState(false), [note, setNote] = useState(''), [busy, setBusy] = useState<'build' | 'change' | null>(null);
  const reload = useCallback(() => {void sub.reload();}, [sub]);
  const slice = useMemo(() => plan ? planSlice(plan, parts) : {text: '', more: false}, [plan, parts]);
  const build = async () => {
    setBusy('build');
    try {await approvePlan(chatId, subChatId); toast.show(PLAN_BUILT_TOAST, 'success'); nav.pop(); onBuilt?.();}
    catch (failure) {toast.show(writeFailureText(failure), 'error');}
    finally {setBusy(null);}
  };
  const change = async () => {
    setBusy('change');
    try {await changePlan(chatId, subChatId, note); toast.show('Отправлено агенту', 'info'); setEditing(false); setNote(''); await sub.reload();}
    catch (failure) {toast.show(writeFailureText(failure), 'error');}
    finally {setBusy(null);}
  };
  const body = () => {
    if (sub.forbidden) return <NoAccess info={sub.forbidden} section="План" onBack={nav.pop} onRecheck={async () => {await recheckAccess(); reload();}}/>;
    if (!sub.data) {
      if (sub.loading && !sub.error) return <View style={s.pad}>{LOADING_WIDTHS.map((width, index) => <SkeletonBlock key={index} w={width} h={14} style={s.skeleton}/>)}</View>;
      if (sub.error && sub.status !== 404) return sub.code && OFFLINE_CODES.includes(sub.code) ? <OfflineState onRetry={reload}/> : <ErrorState what="план" detail={sub.error} onRetry={reload}/>;
    }
    if (!plan) return <StateView icon="list" title={PLAN_NONE.title} detail={PLAN_NONE.text} action={<LinkButton title="Назад" onPress={nav.pop}/>}/>;
    return <View style={s.pad}>
      {answered ? <Text accessibilityLiveRegion="polite" style={s.done}>{PLAN_DONE_LINE}</Text> : null}
      <AiMarkdown text={slice.text}/>
      {slice.more ? <LinkButton title="Показать дальше" onPress={() => setParts(value => value + 1)}/> : null}
    </View>;
  };
  const waiting = !!plan && !answered;
  return <View style={ui.screen}>
    <ScreenHeader title="План" subtitle={name} back={nav.pop}/>
    <ScrollView style={s.fill} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={sub.refreshing} onRefresh={reload} colors={[palette.accent]} tintColor={palette.accent}/>}>{body()}</ScrollView>
    {waiting ? <View style={s.bar}>
      {!canDecide ? <LockedNote text="Решения принимает владелец"/> : editing ? <>
        <TextInput accessibilityLabel="Что изменить" value={note} onChangeText={setNote} multiline autoFocus placeholder="Что изменить" placeholderTextColor={palette.subtle} selectionColor={palette.accent} style={[ui.input, ui.inputMultiline, s.note]}/>
        <View style={s.row}><View style={s.grow}><Button title="Отмена" variant="secondary" onPress={() => setEditing(false)}/></View><View style={s.grow}><Button title="Отправить" disabled={!note.trim()} loading={busy === 'change'} onPress={() => void change()}/></View></View>
      </> : <View style={s.row}>
        <View style={s.grow}><Button title="Собрать по плану" loading={busy === 'build'} onPress={() => void build()}/></View>
        <View style={s.grow}><Button title="Изменить" variant="secondary" disabled={!!busy} onPress={() => setEditing(true)}/></View>
      </View>}
    </View> : null}
  </View>;
}

const s = StyleSheet.create({
  fill: {flex: 1}, content: {paddingBottom: 24}, pad: {paddingHorizontal: 16, paddingTop: 12, gap: 10}, skeleton: {marginVertical: 5},
  done: {fontSize: 14, fontWeight: '600', color: palette.success},
  bar: {gap: 8, paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg},
  row: {flexDirection: 'row', gap: 8, flexWrap: 'wrap'}, grow: {flexGrow: 1, flexBasis: 140, minWidth: 0}, note: {minHeight: 72, textAlignVertical: 'top'},
});
