import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {useResource} from '../api';
import {call, rpcPath} from '../native';
import {EnterRow, WorkingDot, resetEntered} from '../motion';
import {palette} from '../theme';
import {Button, Icon, LinkButton, Sheet} from '../ui';
import {HairRow, StatusDot} from './Rows';
import {buildAgents, type AgentRow, type ChatNamer, type RunLike} from '../gora/agents-working';
import {chatKeyOfSub, HUB_KEY} from '../gora/live-chats';
import {cachedProjectChat, refreshProjects, type ProjectOverview} from '../gora/projects';
import {useToast} from './Toast';
import {writeFailureText} from '../gora/write-error';
import {ROLE_WRITE_DENIED} from './NoAccess';
import {PressableText} from './PressableText';
import {useServerHas} from '../gora/capabilities';
import {RUN_ACTIVITY} from '../gora/helper-steps';
import {HelperStepsSheet, type HelperRef} from '../screens/project/HelperStepsSheet';

export const AGENTS_TITLE = 'Агенты в работе';
export const AGENTS_EMPTY = 'Сейчас никто не работает';
export const AGENTS_SCOPE = 'agents-sheet';

type Chat = {id: string; name?: string | null};

/** Names the answers running in conversations: Gora, a project's own chat, or the chat the phone knows this sub-chat of. */
export function chatNamer(projects: ProjectOverview[], chats: Chat[] | null | undefined): ChatNamer {
  return (run: RunLike) => {
    const sub = run.subChatId ?? null;
    if (sub) {
      const project = projects.find(item => cachedProjectChat(item.id)?.subChatId === sub);
      if (project) return {key: project.projectChatId, title: project.name};
      const key = chatKeyOfSub(sub);
      if (key === HUB_KEY) return {key, title: 'Gora'};
      if (key) {const name = chats?.find(chat => chat.id === key)?.name; return {key, title: name?.trim() || 'Беседа'};}
    }
    return null;
  };
}

/**
 * A05 «Агенты в работе»: what works and what waits, over every project, in one sheet that grows from the pill. First «Ждут вас», then one
 * group per project (the urgent first, a line «Помощники · 2» when its helpers run), then «Беседы» (answers being written). A row opens its task
 * or conversation, where the question or approval is answered (never in the sheet); «Остановить» asks inline with «Остановить задачу», and
 * for a conversation stops the answer at once. A helper opens its steps in a sheet over this one (never a chat): «Помощники» lists the ones the server
 * ties to no project, and the line «Помощники · 2» of a project opens its own — the line is the entry, there is no second block. The data is the pill's own, polled every 5 s while the sheet is open.
 */
export function AgentsSheet({visible, onClose, projects, runs, headless, helpers, canStop, onOpenRow, onOpenProject, onAllTasks}: {
  visible: boolean; onClose: () => void; projects: ProjectOverview[]; runs: RunLike[]; headless: RunLike[]; helpers: RunLike[]; canStop: boolean;
  onOpenRow: (row: AgentRow) => void; onOpenProject?: (projectId: string) => void; onAllTasks: () => void;
}) {
  const toast = useToast();
  const chats = useResource<Chat[]>(visible ? rpcPath('chats.list', {}) : null, {active: visible, cache: false});
  const namer = useMemo(() => chatNamer(projects, chats.data), [projects, chats.data]);
  const view = useMemo(() => buildAgents({projects, runs, headless, helpers, name: namer}), [projects, runs, headless, helpers, namer]);
  const hasSteps = useServerHas(RUN_ACTIVITY), [asking, setAsking] = useState<string | null>(null), [steps, setSteps] = useState<HelperRef | null>(null), [unfolded, setUnfolded] = useState<Record<string, boolean>>({});
  // The rows stagger in once per opening, never when the list refreshes under the finger.
  useEffect(() => {if (visible) {resetEntered(AGENTS_SCOPE); setAsking(null);} else setSteps(null);}, [visible]);
  const stopTask = useCallback(async (row: AgentRow) => {
    setAsking(null);
    try {await call('projectOrchestrator.cancelTask', {taskId: row.task!.id}, true); toast.show('Задача остановлена'); refreshProjects();}
    catch (failure) {toast.show(writeFailureText(failure), 'error');}
  }, [toast]);
  const stopChat = useCallback(async (row: AgentRow) => {
    try {await call('runs.cancel', row.runId ? {runId: row.runId} : {subChatId: row.subChatId ?? undefined}, true); toast.show('Ответ остановлен: его можно продолжить'); refreshProjects();}
    catch (failure) {toast.show(writeFailureText(failure), 'error');}
  }, [toast]);
  let index = 0;
  const empty = view.groups.length === 0;
  const openSteps = useCallback((row: AgentRow) => {if (row.runId) setSteps({runId: row.runId, title: row.title, provider: row.provider, model: row.model, effort: row.effort});}, []);
  const helperRow = (row: AgentRow, first: boolean) => <EnterRow key={row.key} scope={AGENTS_SCOPE} itemKey={row.key} index={index++}>
    <HairRow first={first} title={row.title} line={row.line} leading={<WorkingDot size={10}/>} label={hasSteps ? `Помощник: ${row.title}. ${row.line}. Шаги` : `Помощник: ${row.title}. ${row.line}`} chevron={hasSteps} onPress={hasSteps ? () => openSteps(row) : undefined}/>
  </EnterRow>;
  return <><Sheet visible={visible} onClose={onClose} title={AGENTS_TITLE}
    footer={<View style={s.footer}><LinkButton title="Все задачи" onPress={() => {onClose(); onAllTasks();}}/></View>}>
    {empty ? <Text accessibilityLiveRegion="polite" style={s.empty}>{AGENTS_EMPTY}</Text> : null}
    {view.groups.map(group => <View key={group.id} style={s.group}>
      <Text accessibilityRole="header" style={s.groupLabel}>{group.title}</Text>
      {group.rows.map((row, rowIndex) => row.kind === 'helper' ? helperRow(row, rowIndex === 0) : <EnterRow key={row.key} scope={AGENTS_SCOPE} itemKey={row.key} index={index++}>
        <HairRow first={rowIndex === 0} title={row.title} line={row.line} lineTone={row.waiting ? 'warning' : undefined}
          leading={row.waiting ? <StatusDot kind="waiting" size={10}/> : <WorkingDot size={10}/>}
          label={`${row.title}. ${row.line}`}
          onPress={() => {onClose(); onOpenRow(row);}}
          trailing={row.stoppable && canStop && asking !== row.key ? <PressableText label="Остановить" accessibilityLabel={`Остановить: ${row.title}`} onPress={() => row.kind === 'task' ? setAsking(row.key) : void stopChat(row)}/> : null}/>
        {asking === row.key ? <View style={s.confirm}>
          <Button title="Остановить задачу" variant="danger" size="sm" onPress={() => void stopTask(row)}/>
          <Button title="Отмена" variant="ghost" size="sm" onPress={() => setAsking(null)}/>
        </View> : null}
      </EnterRow>)}
      {group.helpers > 0 && group.projectId ? <HairRow first={group.rows.length === 0} icon="bot" title={`Помощники · ${group.helpers}`} chevron={!group.helperRows?.length} value={group.helperRows?.length ? (unfolded[group.id] ? 'Скрыть' : 'Показать') : undefined}
        label={`Помощники: ${group.helpers}. ${unfolded[group.id] ? 'Скрыть' : 'Показать'}`}
        onPress={() => group.helperRows?.length ? setUnfolded(previous => ({...previous, [group.id]: !previous[group.id]})) : (onClose(), onOpenProject?.(group.projectId!))}/> : null}
      {unfolded[group.id] ? group.helperRows?.map((row, rowIndex) => helperRow(row, rowIndex === 0 && false)) : null}
    </View>)}
    {!canStop && !empty ? <View style={s.lock}><Icon name="lock" size={14} color={palette.muted}/><Text style={s.lockText}>{ROLE_WRITE_DENIED}</Text></View> : null}
  </Sheet>
  <HelperStepsSheet helper={steps} onClose={() => setSteps(null)}/>
  </>;
}

const s = StyleSheet.create({
  group: {marginHorizontal: -16},
  groupLabel: {fontSize: 13, lineHeight: 18, fontWeight: '600', color: palette.muted, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 2},
  empty: {fontSize: 15, lineHeight: 22, color: palette.muted, paddingVertical: 16, textAlign: 'center'},
  footer: {alignItems: 'flex-start'},
  confirm: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingLeft: 68, paddingBottom: 10},
  lock: {flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32},
  lockText: {flex: 1, fontSize: 13, lineHeight: 18, color: palette.muted},
});
