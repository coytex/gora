import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {ScrollView, StyleSheet, View} from 'react-native';
import {call, rpcPath} from '../../native';
import {useResource} from '../../api';
import {EnterRow} from '../../motion';
import {palette} from '../../theme';
import {Icon} from '../../ui';
import {HairRow, StatusDot} from '../../components/Rows';
import {useDeviceAccess} from '../../gora/device-access';
import {goalLine, loadMcp, mcpSummary, mcpDotKind, planTitle, extractPlan, resultsLine, terminalLine, type McpResult} from '../../gora/project-hub';
import {projectPage} from './pages';
import type {GoalBoardView, ResultFeed, TerminalSessionRow} from '../../gora/contracts';

export const HUB_SCOPE = 'project-hub';
export type PlanRow = {subChatId: string; chatId: string; title: string};
/** The name of a plan per sub-chat, read once (the text of a plan does not change; a new plan is a new part of the same sub-chat and is named when the page is opened). */
const planTitles = new Map<string, string>();

/** The pending plans of a project's chats (`chats.getPendingPlanApprovals`), up to three, each named by the first line of its plan (read lazily; a plan that cannot be read is just «План»). */
export function usePendingPlans(subChatIds: string[], active: boolean, version: unknown): PlanRow[] {
  const [rows, setRows] = useState<PlanRow[]>([]);
  const key = subChatIds.join(',');
  useEffect(() => {
    if (!active || !subChatIds.length) {setRows([]); return;}
    let alive = true;
    void (async () => {
      try {
        const pending = (await call<Array<{subChatId: string; chatId: string}>>('chats.getPendingPlanApprovals', {openSubChatIds: subChatIds})).slice(0, 3);
        const named = await Promise.all(pending.map(async item => {
          try {
            const known = planTitles.get(item.subChatId);
            if (known) return {...item, title: known};
            const sub = await call<{messages: unknown} | null>('chats.getSubChatMessagesPage', {id: item.subChatId, limit: 40, maxBytes: 1024 * 1024});
            const title = planTitle(extractPlan(sub?.messages));
            planTitles.set(item.subChatId, title);
            return {...item, title};
          } catch {return {...item, title: 'План'};}
        }));
        if (alive) setRows(named);
      } catch {if (alive) setRows([]);}
    })();
    return () => {alive = false;};
  }, [key, active, version]); // eslint-disable-line react-hooks/exhaustive-deps
  return rows;
}

export type DetailsPaneProps = {
  projectId: string; active: boolean; /** versions waiting for this project (from the shared decisions list) */ versionsWaiting: number; subChatIds: string[]; tasksVersion: unknown;
  hasFolder: boolean; uncommitted: number; engine: string; mcp: McpResult | null;
  onResults: () => void; onPlan: (row: PlanRow) => void; onGoal: () => void; onFiles: () => void; onTerminal: () => void; onMcp: () => void; onSettings: () => void;
};

/** The state of the MCP overview for the hub and its sheet: loaded when the segment first shows, again on pull. */
export function useMcpState(projectId: string, active: boolean) {
  const [mcp, setMcp] = useState<McpResult | null>(null);
  const load = useCallback(async () => {setMcp(await loadMcp(projectId));}, [projectId]);
  useEffect(() => {if (active && !mcp) void load();}, [active, mcp, load]);
  return {mcp, reload: load};
}

/**
 * B18 «Проект»: the daily things of a project in one list (a glyph on the left, a living line, a chevron): Результаты first, then the
 * plans that wait, Цель проекта, Файлы, Терминал, MCP, Настройки проекта. A line that cannot be read is left empty and the row still works.
 * Rows that need a folder or a page not built yet are not on the screen.
 */
export function DetailsPane({projectId, active, versionsWaiting, subChatIds, tasksVersion, hasFolder, uncommitted, engine, mcp, onResults, onPlan, onGoal, onFiles, onTerminal, onMcp, onSettings}: DetailsPaneProps) {
  const access = useDeviceAccess();
  const [opened, setOpened] = useState(false);
  useEffect(() => {if (active) setOpened(true);}, [active]);
  const feed = useResource<ResultFeed>(opened ? rpcPath('results.list', {projectId}) : null, {active, topics: ['waiting', 'projects'], cache: false});
  const goal = useResource<GoalBoardView>(opened ? rpcPath('goalBoard.get', {projectId}) : null, {active, topics: ['tasks', 'projects'], cache: false});
  const terminalPage = projectPage('terminal'), filesPage = projectPage('files');
  const canTerminal = access.canRead('terminal') && !!terminalPage && hasFolder;
  const sessions = useResource<TerminalSessionRow[]>(opened && canTerminal ? rpcPath('terminal.listSessionsByScopeKey', {scopeKey: `mobile:${projectId}`}) : null, {active, cache: false});
  const plans = usePendingPlans(subChatIds, opened && active, tasksVersion);
  const summary = useMemo(() => mcp?.state === 'ok' ? mcpSummary(mcp.overview.servers) : null, [mcp]);
  const mcpLine = mcp?.state === 'ok' ? summary!.line : mcp?.state === 'missing' ? 'Сервер ещё не показывает MCP' : '';
  const any = !!feed.data?.cards?.length;
  let order = 0;
  const item = (key: string, node: React.ReactElement) => <EnterRow key={key} scope={HUB_SCOPE + projectId} itemKey={key} index={order++}>{node}</EnterRow>;
  const rows: React.ReactElement[] = [];
  let first = true;
  const push = (key: string, props: React.ComponentProps<typeof HairRow>) => {rows.push(item(key, <HairRow first={first} lines={2} lineLines={2} chevron {...props}/>)); first = false;};
  push('results', {icon: 'layers', title: 'Результаты', line: resultsLine(versionsWaiting, any), onPress: onResults});
  for (const plan of plans) push(`plan:${plan.subChatId}`, {icon: 'list', title: plan.title, line: 'Ждёт одобрения', lineTone: 'warning', onPress: () => onPlan(plan), label: `План: ${plan.title}. Ждёт одобрения`});
  push('goal', {icon: 'flag', title: 'Цель проекта', line: goal.data ? goalLine(goal.data) : '', onPress: onGoal});
  if (hasFolder && access.canRead('files') && filesPage) push('files', {icon: 'folder', title: 'Файлы', line: uncommitted > 0 ? `изменено ${uncommitted}` : '', onPress: onFiles});
  if (canTerminal) push('terminal', {icon: 'terminal', title: 'Терминал', line: sessions.data ? terminalLine(sessions.data) : '', onPress: onTerminal});
  push('mcp', {icon: 'plug', title: 'MCP', line: mcpLine, onPress: onMcp, trailing: summary?.dot ? <View style={s.trail}><StatusDot kind={mcpDotKind(summary.dot)} size={9}/><Icon name="chevron-right" size={18} color={palette.subtle}/></View> : undefined, label: `MCP. ${mcpLine}`.trim()});
  push('settings', {icon: 'settings', title: 'Настройки проекта', line: engine, onPress: onSettings});
  return <ScrollView style={s.fill} contentContainerStyle={s.content}><View>{rows}</View></ScrollView>;
}

const s = StyleSheet.create({fill: {flex: 1}, content: {paddingBottom: 48}, trail: {flexDirection: 'row', alignItems: 'center', gap: 8}});
