import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {call, errorCode, failureText, rpcPath} from '../../native';
import {sendFailureReason} from '../../gora/chat-status';
import {useNav, useScreenActive} from '../../nav';
import {ActionSheet, Icon, IconButton, useToast} from '../../ui';
import {palette} from '../../theme';
import {taskActions} from '../../gora/task-actions';
import {useTaskControls} from '../../components/TaskList';
import {useCanHide} from '../../components/TaskMenu';
import {TaskHeaderCard} from '../../components/TaskHeader';
import {attentionReason, isActive, isFailed, isRestarting, isVisible, needsOwner, refreshProjects, sortTasks, statusOf, statusText, useRestarting, type ProjectTask} from '../../gora/projects';
import {useProjectTasks} from '../../gora/project-tasks';
import {taskPoll, useTaskEvents} from '../../gora/task-events';
import {ProjectScreen} from '../ProjectScreen';
import {Conversation} from './Conversation';
import {CHAT} from './chat-metrics';
import {modelLabel} from './models';
import {useHubPersonality} from '../../gora/personalities';
import {leaveConversation} from '../../gora/fresh-chats';
import {archiveChats, failureLine, restoreChats, restoredText} from '../../gora/chat-actions';
import {useDeviceAccess} from '../../gora/device-access';

/** The hub chat (Gora's personal assistant): «Главный чат», the personality is a row of the menu, the second branches switch the page. */
export function HubScreen({root = false, autoSend}: {root?: boolean; autoSend?: string}) {
  const [branch, setBranch] = useState<{chatId: string; subChatId: string} | null>(null), [pick, setPick] = useState(false);
  const personality = useHubPersonality();
  return <>
    <Conversation key={branch?.subChatId ?? 'hub'} target={branch ? {kind: 'chat', chatId: branch.chatId, subChatId: branch.subChatId} : {kind: 'hub'}} title="Gora" subtitle="Главный чат" back={!root} autoSend={autoSend}
      persona={personality.shown && personality.items.length > 1 ? {name: personality.shown.name, onOpen: () => setTimeout(() => setPick(true), 280)} : undefined}
      onOpenBranch={(subChatId, chatId) => {if (chatId) setBranch({chatId, subChatId});}}
      empty={{title: 'Что обсудим?', text: ''}}/>
    <PersonalitySheet visible={pick} onClose={() => setPick(false)}/>
  </>;
}

/**
 * 2.0.0-beta.37: the hub's personality, as the server has it (`chatModes.getActive`), re-read each time the list opens. A pick here is
 * the only write and applies from the next message; nothing is kept on the phone. Opened from the «Личность» row of the menu (A15).
 */
export function PersonalitySheet({visible, onClose}: {visible: boolean; onClose: () => void}) {
  const toast = useToast();
  const personality = useHubPersonality();
  const {reload} = personality;
  useEffect(() => {if (visible) void reload();}, [visible, reload]);
  const pick = async (id: string) => {
    if (id === personality.shownId) return;
    const name = personality.items.find(item => item.id === id)?.name ?? '';
    const ok = await personality.choose(id);
    toast.show(ok ? `Личность «${name}» — со следующего сообщения` : 'Не удалось сменить личность', ok ? 'success' : 'error');
  };
  return <ActionSheet visible={visible} onClose={onClose} title="Личность ассистента"
    actions={personality.items.map(item => ({label: item.name, selected: item.id === personality.shownId, onPress: () => void pick(item.id)}))}/>;
}

/**
 * Any chat by id (archived ones, document chats, plain workspace chats). `archived`: opened from «Архив бесед» to read — a line over the
 * feed says «В архиве» with «Восстановить» (one touch, an «Отменить» toast; the line goes once it is restored). A conversation made from
 * «+» that is left without a message or a draft is deleted by the server call `chats.delete` (see fresh-chats.ts).
 */
export function ChatScreen({chatId, subChatId, title, subtitle, archived = false}: {chatId: string; subChatId?: string | null; title: string; /** the line under the title (a conversation with an agent names the agent); none = the project's name */ subtitle?: string; archived?: boolean}) {
  // Another ответвление of the same chat (A16): the page is shown again on that sub-chat (the key re-creates the conversation).
  const [sub, setSub] = useState<string | null>(subChatId ?? null), [archivedNow, setArchivedNow] = useState(archived);
  return <Conversation key={sub ?? 'main'} target={{kind: 'chat', chatId, subChatId: sub}} title={title} subtitle={subtitle} watchRuns archived={archivedNow} onLeave={state => {void leaveConversation(chatId, state);}}
    onOpenBranch={id => setSub(id)} composerLine={archived ? <ArchivedStrip chatId={chatId} onChange={setArchivedNow}/> : undefined}/>;
}

/** «В архиве · Восстановить» (A11): restores now, the toast offers «Отменить» (back to the archive). */
export function ArchivedStrip({chatId, onChange}: {chatId: string; onChange?: (archived: boolean) => void}) {
  const toast = useToast(), access = useDeviceAccess();
  const [state, setStateRaw] = useState<'archived' | 'busy' | 'restored'>('archived');
  const setState = (next: 'archived' | 'busy' | 'restored') => {setStateRaw(next); if (next !== 'busy') onChange?.(next === 'archived');};
  if (state === 'restored') return null;
  const restore = async () => {
    setState('busy');
    const result = await restoreChats([chatId]);
    if (result.failed.length) {setState('archived'); toast.show(failureLine(result, 1), 'error'); return;}
    setState('restored'); invalidate('chats');
    toast.show(restoredText(1), 'success', {label: 'Отменить', duration: 6000, onPress: () => {
      void archiveChats([chatId]).then(back => {
        if (back.failed.length) toast.show(failureLine(back, 1), 'error'); else {setState('archived'); invalidate('chats');}
      });
    }});
  };
  return <View accessibilityRole="summary" style={s.archived}>
    <Icon name="archive" size={16} color={palette.muted}/>
    <Text style={s.archivedText}>В архиве</Text>
    {access.canWrite('projects') ? <Pressable accessibilityRole="button" accessibilityLabel="Восстановить" disabled={state === 'busy'} hitSlop={8} onPress={() => void restore()} style={s.archivedAction}><Text style={s.archivedLink}>Восстановить</Text></Pressable> : null}
  </View>;
}

/**
 * A task chat: the agent's own conversation. Follow-ups go through the orchestrator (sendToTask), which
 * queues them after the current turn or interrupts it — so writing while the agent works is always possible.
 * 2.0.0-beta.40: a header card (goal, status, last activity, result, Остановить / Повторить / К проекту) and a switcher to the project's other tasks.
 */
export function TaskChatScreen({task: initial, project, fromProject = false}: {task: ProjectTask; project: string; fromProject?: boolean}) {
  const nav = useNav(), toast = useToast(), active = useScreenActive();
  const [picked, setPicked] = useState<ProjectTask | null>(null), [others, setOthers] = useState(false);
  const base = picked ?? initial;
  const live = useTaskEvents(active);
  const fresh = useResource<ProjectTask | null>(rpcPath('projectOrchestrator.taskForChat', {chatId: base.taskChatId}), {active, poll: taskPoll(live), topics: ['tasks'], cache: false});
  const siblings = useProjectTasks(base.projectId, active);
  const task = fresh.data && fresh.data.id === base.id ? fresh.data : base;
  useRestarting();
  const [urgentPick, setUrgent] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const controls = useTaskControls(() => {void fresh.reload(); void siblings.tasks.reload();});
  const failed = isFailed(task), reason = attentionReason(task), status = statusOf(task);
  const working = isActive(task), urgent = urgentPick && working;   // «Срочно» only makes sense while the agent works
  const other = sortTasks((siblings.tasks.data ?? []).filter(item => item.id !== task.id && isVisible(item)));
  const toProject = () => fromProject ? nav.pop() : nav.push(<ProjectScreen projectId={task.projectId} name={project}/>);
  const send = useCallback(async (message: string, running: boolean) => {
    if (!message) return false;
    const later = !urgent && (running || isActive(task));
    try {
      const result = await call<unknown>('projectOrchestrator.sendToTask', {taskId: task.id, message, delivery: later ? 'after_turn' : 'interrupt'}, true);
      const notice = taskActions.notice(result);
      toast.show(notice || (later ? 'Отправлено — агент прочитает после текущего шага' : 'Отправлено агенту'), notice ? 'info' : 'success');setUrgent(false);setProblem(null);
      void fresh.reload(); refreshProjects(); invalidate('tasks');
      return true;
    } catch (failure) {
      // The message stays in the composer. A typed engine error (ENGINE_UNAVAILABLE, LIMIT) or a bare HTTP_500 from the server explains
      // itself with «Повторить» / «Сменить модель» instead of a toast that vanishes (and a bare «Ответ остановлен.» in the chat).
      const message = (failure as {message?: unknown} | null)?.message, text = sendFailureReason(errorCode(failure), typeof message === 'string' ? message : null);
      if (text) setProblem(text); else toast.show(failureText(failure), 'error');
      return false;
    }
  }, [task, toast, fresh, urgent]);
  const canHide = useCanHide(task);
  const menuActions = [
      ...(failed ? [{label: 'Повторить…', icon: 'refresh' as const, onPress: () => controls.retry(task)}, ...(canHide ? [{label: 'Скрыть задачу', icon: 'close' as const, onPress: () => controls.dismiss(task)}] : [])] : []),
      ...(needsOwner(task) && status === 'needs_input' ? [{label: 'Отметить решённым', icon: 'check' as const, onPress: () => void controls.resolve(task)}] : []),
      ...(isActive(task) && !isRestarting(task) ? [{label: 'Остановить задачу', icon: 'close' as const, danger: true, onPress: () => controls.stop(task)}] : []),
      // «К проекту» and «Другие задачи» live on the header card only (they were here twice); «Срочно» only while the agent works.
      ...(working ? [{label: urgent ? 'Обычная доставка: после текущего шага' : 'Срочно: следующее сообщение прервёт агента', icon: 'zap' as const, selected: urgent, onPress: () => setUrgent(value => !value)}] : []),
    
  ];
  return <>
    <Conversation key={task.id} target={{kind: 'chat', chatId: task.taskChatId, subChatId: task.taskSubChatId ?? null}} title={task.title || 'Задача'} watchRuns modelFit="tasks"
      subtitle={urgent ? 'Следующее сообщение прервёт агента' : project} sendOverride={send} menuExtra={menuActions} urgent={working ? {on: urgent, toggle: () => setUrgent(value => !value)} : undefined}
      onStop={() => controls.stop(task)} sendProblem={problem ? {text: problem, onDismiss: () => setProblem(null)} : null} changeModel={failed || problem ? () => controls.retry(task) : undefined}
      header={({lastAnswer, scrolled}) => <TaskHeaderCard task={task} others={other.length} controls={controls} onProject={toProject} onOthers={() => setOthers(true)} lastAnswer={lastAnswer} scrolled={scrolled}/>}
      empty={{title: task.title || 'Задача', text: `Задача проекта «${project}». Агент ещё не ответил.`}}/>
    {controls.sheet}
    <ActionSheet visible={others} onClose={() => setOthers(false)} title="Другие задачи проекта" wrap actions={other.map(item => ({id: item.id, label: item.title || 'Задача', detail: statusText(item), icon: 'tasks' as const, onPress: () => setPicked(item)}))}/>
  </>;
}

const s = StyleSheet.create({
  persona: {flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: 150, height: 30, paddingHorizontal: 10, borderRadius: 15, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  personaText: {fontSize: 12.5, fontWeight: '600', color: palette.muted, flexShrink: 1},
  headRow: {flexDirection: 'row', alignItems: 'center', gap: 4},
  archived: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 56, marginHorizontal: CHAT.composerMargin, marginBottom: CHAT.composerGap, paddingLeft: 16, paddingRight: 4, borderRadius: CHAT.composerRadius, backgroundColor: palette.surfaceAlt, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  archivedText: {flex: 1, fontSize: 15, lineHeight: 20, color: palette.muted},
  archivedAction: {minHeight: 44, justifyContent: 'center', paddingHorizontal: 12},
  archivedLink: {fontSize: 14, fontWeight: '600', color: palette.accent},
});
