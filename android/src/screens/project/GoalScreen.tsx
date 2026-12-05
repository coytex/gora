import React, {useCallback, useMemo, useState} from 'react';
import {ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {call, rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {EnterRow} from '../../motion';
import {palette} from '../../theme';
import {Button, ErrorState, LinkButton, LockedNote, NoAccess, OfflineState, ScreenHeader, ui, useConfirm, useToast} from '../../ui';
import {HairRow, SectionLabel, StatusDot} from '../../components/Rows';
import {ListSkeleton} from '../../components/Skeleton';
import {recheckAccess, useDeviceAccess} from '../../gora/device-access';
import {OFFLINE_CODES} from '../../gora/contracts/errors';
import {GOAL_ITEM_WORDS, GOAL_TEXT_MAX, goalDot, goalLine, launchLabel, unansweredQuestions} from '../../gora/project-hub';
import {refreshProjects, type ProjectTask} from '../../gora/projects';
import {writeFailureText} from '../../gora/write-error';
import type {GoalBoardView} from '../../gora/contracts';
import {ChatScreen, TaskChatScreen} from '../chat/ChatScreens';

type Busy = 'start' | 'recheck' | 'launch' | 'answer' | null;
export const GOAL_PLACEHOLDER = 'Например: привести проект к релизу';

/** The second line of a board item: «Ждёт запуска · после «Шапка»» and, under it, why the item is there (server text of the agent, muted). */
export function goalItemLine(item: GoalBoardView['items'][number]): string {
  const head = [GOAL_ITEM_WORDS[item.state], item.waitsFor.length ? `после «${item.waitsFor[0]}»${item.waitsFor.length > 1 ? ` и ещё ${item.waitsFor.length - 1}` : ''}` : ''].filter(Boolean).join(' · ');
  return item.why.trim() ? `${head}\n${item.why.trim()}` : head;
}

/**
 * B26 «Цель проекта»: state a goal, the project agent looks the project over and puts the things to do on a board, asks what it lacks in one
 * list of questions, and «Запустить всё» turns the items into tasks. The page follows the board's phase (`none`, `inspecting`, `ready`,
 * `launched`, `clear`). The labels of the item states are the phone's, the server sends only codes.
 */
export function GoalScreen({projectId, name, tasks = [], onOpenChat}: {projectId: string; name: string; tasks?: ProjectTask[]; onOpenChat?: () => void}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), confirm = useConfirm(), access = useDeviceAccess(), canWrite = access.canWrite('projects');
  const board = useResource<GoalBoardView>(rpcPath('goalBoard.get', {projectId}), {active, topics: ['tasks', 'projects'], poll: 8000, cache: false});
  const data = board.data;
  const [busy, setBusy] = useState<Busy>(null), [goal, setGoal] = useState(''), [editing, setEditing] = useState(false), [answers, setAnswers] = useState<Record<string, string>>({});
  const reload = useCallback(() => {void board.reload();}, [board]);
  const run = useCallback(async (kind: Exclude<Busy, null>, action: () => Promise<unknown>, done?: string) => {
    setBusy(kind);
    try {await action(); if (done) toast.show(done, 'success'); refreshProjects(); invalidate('projects'); await board.reload();}
    catch (failure) {toast.show(writeFailureText(failure), 'error');}
    finally {setBusy(null);}
  }, [board, toast]);
  const start = (text: string) => run('start', async () => {await call('goalBoard.start', {projectId, goal: text.trim()}, true); setEditing(false); setGoal('');});
  const restart = (text: string) => data && data.items.length ? confirm.ask({title: 'Начать заново?', text: 'Доска дел будет очищена.', confirm: 'Начать заново', danger: true, onConfirm: () => void start(text)}) : void start(text);
  const openItem = (item: GoalBoardView['items'][number]) => {
    if (!item.chatId) return;
    const task = tasks.find(candidate => candidate.taskChatId === item.chatId);
    nav.push(task ? <TaskChatScreen task={task} project={name} fromProject/> : <ChatScreen chatId={item.chatId} title={item.chatName || item.title}/>);
  };
  const pending = useMemo(() => data ? unansweredQuestions(data) : [], [data]);
  const launch = data ? launchLabel(data) : null;
  const field = (value: string, onChange: (text: string) => void, label: string) => <TextInput accessibilityLabel={label} value={value} onChangeText={text => onChange(text.slice(0, GOAL_TEXT_MAX))} editable={canWrite} multiline placeholder={GOAL_PLACEHOLDER} placeholderTextColor={palette.subtle} selectionColor={palette.accent} style={[ui.input, ui.inputMultiline, s.goalInput]}/>;
  const body = () => {
    if (board.forbidden) return <NoAccess info={board.forbidden} section="Цель проекта" onBack={nav.pop} onRecheck={async () => {await recheckAccess(); reload();}}/>;
    if (!data) {
      if (board.loading && !board.error) return <View style={s.pad}><ListSkeleton count={3} rowHeight={56}/></View>;
      return board.code && OFFLINE_CODES.includes(board.code) ? <OfflineState onRetry={reload}/> : <ErrorState what="цель проекта" detail={board.error} onRetry={reload}/>;
    }
    if (data.phase === 'none') return <View style={s.block}>
      <Text style={s.label}>Какая цель?</Text>{field(goal, setGoal, 'Какая цель?')}
      <Button title="Начать" disabled={!canWrite || !goal.trim()} loading={busy === 'start'} onPress={() => void start(goal)}/>
      {!canWrite ? <LockedNote/> : null}
    </View>;
    if (data.phase === 'inspecting') return <View style={s.block}>
      <View style={s.inspect} accessibilityLiveRegion="polite"><ActivityIndicator color={palette.accent}/><Text style={s.goalText}>Агент осматривает проект…</Text></View>
      {onOpenChat ? <LinkButton title="Открыть чат" onPress={() => {nav.pop(); onOpenChat();}}/> : null}
    </View>;
    return <>
      <View style={s.block}>
        {editing ? <>{field(goal, setGoal, 'Цель проекта')}<Button title="Начать заново" disabled={!canWrite || !goal.trim()} loading={busy === 'start'} onPress={() => restart(goal)}/><LinkButton title="Отмена" onPress={() => setEditing(false)}/></>
          : <><Text numberOfLines={2} style={s.goalText}>{data.goal}</Text>{canWrite ? <LinkButton title="Изменить цель" onPress={() => {setGoal(data.goal); setEditing(true);}}/> : null}</>}
      </View>
      {data.phase === 'clear' ? <View style={s.block}><Text style={s.done} accessibilityLiveRegion="polite">Всё сделано</Text></View> : null}
      {pending.length ? <View>
        <SectionLabel title="Уточнения"/>
        <View style={s.block}>
          {pending.map(question => <View key={question.id} style={s.question}>
            <Text style={s.label}>{question.label}</Text>{question.hint ? <Text style={s.muted}>{question.hint}</Text> : null}
            <TextInput accessibilityLabel={question.label} value={answers[question.id] ?? ''} onChangeText={text => setAnswers(previous => ({...previous, [question.id]: text.slice(0, 500)}))} editable={canWrite} placeholder="Ответ" placeholderTextColor={palette.subtle} selectionColor={palette.accent} style={[ui.input, s.input]}/>
          </View>)}
          <Button title="Сохранить ответы" variant="secondary" disabled={!canWrite || !Object.values(answers).some(text => text.trim())} loading={busy === 'answer'}
            onPress={() => void run('answer', async () => {const given = Object.fromEntries(Object.entries(answers).filter(([, text]) => text.trim()).map(([id, text]) => [id, text.trim()])); await call('goalBoard.answer', {projectId, answers: given}, true); setAnswers({});}, 'Ответы сохранены')}/>
        </View>
      </View> : null}
      {data.items.length ? <View>
        <SectionLabel title="Дела" count={data.items.length}/>
        {data.items.map((item, index) => <EnterRow key={item.id} scope={`goal:${projectId}`} itemKey={item.id} index={index}>
          <HairRow first={index === 0} title={item.title} line={goalItemLine(item)} lineTone={item.problem ? 'danger' : undefined} lines={2} lineLines={3} titleStrong={item.problem} danger={item.problem} leading={<StatusDot kind={goalDot(item)} size={10}/>}
            label={`${item.title}. ${GOAL_ITEM_WORDS[item.state]}${item.problem ? '. Нужно решение' : ''}`} onPress={item.chatId ? () => openItem(item) : undefined}/>
        </EnterRow>)}
        <Text style={s.summary}>{goalLine(data)}</Text>
      </View> : null}
      <View style={s.block}>
        {launch ? <Button title={launch} disabled={!canWrite} loading={busy === 'launch'} onPress={() => void run('launch', () => call('goalBoard.launch', {projectId}, true), 'Запущено')}/> : null}
        <Button title="Проверить ещё раз" variant="secondary" disabled={!canWrite} loading={busy === 'recheck'} onPress={() => void run('recheck', () => call('goalBoard.recheck', {projectId}, true))}/>
        {!canWrite ? <LockedNote/> : null}
      </View>
    </>;
  };
  return <View style={ui.screen}>
    <ScreenHeader title="Цель проекта" subtitle={name} back={nav.pop}/>
    <ScrollView style={s.fill} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={board.refreshing} onRefresh={reload} colors={[palette.accent]} tintColor={palette.accent}/>}>{body()}</ScrollView>
    {confirm.sheet}
  </View>;
}

const s = StyleSheet.create({
  fill: {flex: 1}, content: {paddingBottom: 64}, pad: {paddingHorizontal: 16, paddingTop: 12}, block: {gap: 10, paddingHorizontal: 16, paddingTop: 14, alignItems: 'stretch'},
  label: {fontSize: 14, fontWeight: '600', color: palette.ink}, muted: {fontSize: 13, lineHeight: 18, color: palette.muted},
  goalInput: {minHeight: 96, textAlignVertical: 'top'}, goalText: {fontSize: 17, lineHeight: 24, color: palette.ink}, input: {minHeight: 44},
  inspect: {flexDirection: 'row', alignItems: 'center', gap: 12}, done: {fontSize: 17, fontWeight: '600', color: palette.ink},
  question: {gap: 6}, summary: {fontSize: 13, lineHeight: 18, color: palette.muted, paddingHorizontal: 16, paddingTop: 10},
});
