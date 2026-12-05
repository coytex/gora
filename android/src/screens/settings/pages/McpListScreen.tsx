import React, {useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {useNav, useScreenActive} from '../../../nav';
import {palette} from '../../../theme';
import {checkedText, filterServers, newestCheck, refKey, rowLine, sectionsOf, statusOf} from '../../../gora/settings/mcp';
import {useMcpOverview} from '../../../gora/settings/use-mcp';
import {mcpApi} from '../../../gora/settings/mcp';
import type {McpServerInfo} from '../../../gora/contracts';
import {Button, Chip, EmptyState, ErrorState, HairRow, LoadingState, NoAccess, RefreshFailed, SearchField, StateView} from '../../../ui';
import {EnterRow} from '../../../components/EnterRow';
import {Note, Section, SettingsPage, useGuard, useLink, useSettingsAccess, NEEDS_LINK} from '../kit';
import {McpDot} from './McpDot';
import {read} from '../../../gora/settings/access';
import {McpFormScreen} from './McpFormScreen';
import {McpServerScreen} from './McpServerScreen';
import {PluginApprovalsSheet} from './PluginApprovalsSheet';
import {approvalsLine} from '../../../gora/settings/mcp-rules';

export const MCP_ADD = 'Добавить MCP-сервер';

/**
 * C23 «MCP-серверы»: every server with its honest status. «Подключён» only when a live session or a fresh check says so, otherwise
 * «Не проверен». `projectPath` (from a project) filters to that project's servers and the shared ones; the chip on top removes it.
 */
export function McpListScreen({projectPath, projectName}: {projectPath?: string; projectName?: string}) {
  const nav = useNav(), active = useScreenActive(), link = useLink(), {access} = useSettingsAccess();
  const [filter, setFilter] = useState<string | null>(projectPath ?? null), [query, setQuery] = useState(''), [approvalsOpen, setApprovalsOpen] = useState(false);
  const guard = useGuard(read('settings'), 'MCP-серверы', 'settings');
  const mcp = useMcpOverview(active && !guard, filter);
  const can = access.canWrite('settings') && !link.offline;
  // Pull-to-refresh re-reads the config of the engines first (it does not check the connections), then the list.
  const refresh = () => {if (access.canWrite('settings')) void mcpApi.refreshConfig().catch(() => undefined).then(() => mcp.reload()); else void mcp.reload();};
  const add = () => nav.push(<McpFormScreen projectPath={filter ?? undefined} projectName={projectName}/>);
  const all = mcp.servers, shown = filterServers(all, query), sections = sectionsOf(shown, filter);
  const approvals = mcp.overview?.pendingPluginApprovals?.length ?? 0;
  const checked = checkedText(newestCheck(all));
  if (guard) return guard;
  const footer = mcp.phase === 'ready' && access.canWrite('settings') && all.length ? <View style={st.footer}><Button title={MCP_ADD} size="lg" disabled={!can} onPress={add}/>{link.offline ? <Text style={st.footNote}>{NEEDS_LINK}</Text> : null}</View> : null;
  return <SettingsPage title="MCP-серверы" onRefresh={refresh} refreshing={mcp.refreshing} footer={footer}>
    {mcp.phase === 'loading' ? <LoadingState rows={5} rowHeight={56}/> : null}
    {mcp.phase === 'forbidden' ? <NoAccess info={mcp.forbidden} section="Настройки" onRecheck={async () => {await mcp.reload();}}/> : null}
    {mcp.phase === 'old-server' ? <StateView icon="plug" title="Сервер ещё не умеет показывать MCP" detail="Обновите Gora на сервере"/> : null}
    {mcp.phase === 'error' ? <ErrorState what="список MCP" detail={mcp.message} onRetry={() => void mcp.reload()}/> : null}
    {mcp.phase === 'ready' ? <>
      {mcp.stale ? <RefreshFailed text={mcp.offline ? 'Нет связи. Показаны сохранённые серверы' : 'Не удалось обновить'} onRetry={() => void mcp.reload()}/> : null}
      {filter ? <View style={st.chip}><Chip label={`Проект ${projectName ?? filter.split('/').pop()}  ×`} selected onPress={() => setFilter(null)}/></View> : null}
      {approvals ? <HairRow first icon="alert" title={approvalsLine(approvals)} line="Серверы из плагинов" lineTone="warning" chevron onPress={() => setApprovalsOpen(true)}/> : null}
      {all.length > 8 ? <View style={st.search}><SearchField value={query} onChangeText={setQuery} placeholder="Найти сервер"/></View> : null}
      {!all.length ? <EmptyState icon="plug" title="MCP-серверов пока нет" hint="MCP подключает к агентам внешние инструменты: браузер, базы данных, сервисы." actionLabel={access.canWrite('settings') ? MCP_ADD : undefined} onAction={can ? add : undefined}/> : null}
      {all.length && !shown.length ? <Note text="Ничего не найдено. Попробуйте другое слово"/> : null}
      {sections.map((section, sectionIndex) => <Section key={section.key} title={section.title}>
        {section.servers.map((server, index) => <ServerRow key={refKey(server.ref)} server={server} first={index === 0} index={sectionIndex * 4 + index} onPress={() => nav.push(<McpServerScreen serverRef={server.ref} projectName={projectName}/>)}/>)}
      </Section>)}
      {checked && all.length ? <Note text={checked}/> : null}
    </> : null}
    <PluginApprovalsSheet visible={approvalsOpen} overview={mcp.overview} onClose={() => setApprovalsOpen(false)} onChanged={() => void mcp.reload()}/>
  </SettingsPage>;
}

function ServerRow({server, first, index, onPress}: {server: McpServerInfo; first: boolean; index: number; onPress: () => void}) {
  const view = statusOf(server), line = rowLine(server);
  return <EnterRow index={index} scope="mcp-list" itemKey={refKey(server.ref)}>
    <HairRow first={first} leading={<McpDot view={view}/>} title={server.ref.name} line={line.text} lineTone={line.tone === 'muted' || line.tone === 'success' ? 'muted' : line.tone} lines={2} lineLines={3} chevron onPress={onPress} label={`${server.ref.name}. ${view.word}`}/>
  </EnterRow>;
}
const st = StyleSheet.create({
  chip: {paddingHorizontal: 16, paddingVertical: 8, alignItems: 'flex-start'},
  search: {paddingHorizontal: 16, paddingVertical: 8},
  footer: {paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg},
  footNote: {fontSize: 13, color: palette.muted, textAlign: 'center'},
});
