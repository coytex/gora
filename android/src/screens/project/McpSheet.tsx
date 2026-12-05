import React, {useEffect} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {EnterRow, resetEntered} from '../../motion';
import {palette} from '../../theme';
import {Button, ErrorState, NoAccess, Sheet} from '../../ui';
import {PressableText} from '../../components/PressableText';
import {HairRow, StatusDot} from '../../components/Rows';
import {mcpDot, mcpDotKind, mcpGroups, mcpServerLine, mcpSheetSubtitle, type McpResult} from '../../gora/project-hub';
import type {McpServerRow} from '../../gora/contracts';

export const MCP_SCOPE = 'mcp-sheet';
export const MCP_EMPTY = 'MCP-серверов нет';
export const MCP_MISSING = 'Сервер ещё не умеет показывать MCP. Обновите Gora на сервере.';

/**
 * B20 «MCP этого проекта»: which servers are available to the project, their state by the configuration (the sheet says «по настройкам»,
 * a live state comes only with the server's live status) and how many tools they give. A server opens its page (C24), «Войти» the browser
 * sign-in (C28), «Все серверы MCP» the list (C23, where servers are added). The sheet never offers adding or editing itself.
 */
export function McpSheet({visible, onClose, mcp, onRetry, onOpenServer, onLogin, onAll, canLogin}: {
  visible: boolean; onClose: () => void; mcp: McpResult | null; onRetry: () => void; onOpenServer: (server: McpServerRow) => void; onLogin: (server: McpServerRow) => void; onAll: () => void; canLogin: boolean;
}) {
  useEffect(() => {if (visible) resetEntered(MCP_SCOPE);}, [visible]);
  const servers = mcp?.state === 'ok' ? mcp.overview.servers : [];
  const groups = mcpGroups(servers), grouped = groups.length > 1;
  let order = 0;
  const row = (server: McpServerRow, index: number) => {
    const key = `${server.ref.engine}:${server.ref.origin}:${server.ref.name}`, line = mcpServerLine(server), dot = mcpDot(server.status);
    return <EnterRow key={key} scope={MCP_SCOPE} itemKey={key} index={order++}>
      <HairRow first={index === 0} title={server.ref.name} line={line} lineTone={dot === 'auth' ? 'warning' : dot === 'failed' ? 'danger' : undefined} lines={2} lineLines={2} leading={<StatusDot kind={mcpDotKind(dot)} size={10}/>}
        label={`${server.ref.name}. ${line}`} onPress={() => onOpenServer(server)}
        trailing={server.status === 'needs-auth' ? <PressableText label="Войти" accessibilityLabel={`Войти: ${server.ref.name}`} disabled={!canLogin} onPress={() => onLogin(server)}/> : undefined} chevron={server.status !== 'needs-auth'}/>
    </EnterRow>;
  };
  return <Sheet visible={visible} onClose={onClose} title="MCP этого проекта" subtitle={mcp?.state === 'ok' ? mcpSheetSubtitle(servers) : undefined}
    footer={mcp && mcp.state !== 'forbidden' ? <Button title="Все серверы MCP" variant="secondary" size="lg" onPress={onAll}/> : undefined}>
    {!mcp ? <View style={s.skeleton}>{[0, 1, 2].map(index => <View key={index} style={s.skeletonRow}/>)}</View> : null}
    {mcp?.state === 'forbidden' ? <NoAccess section="MCP" area="settings" onBack={onClose}/> : null}
    {mcp?.state === 'missing' ? <Text accessibilityLiveRegion="polite" style={s.text}>{MCP_MISSING}</Text> : null}
    {mcp?.state === 'error' ? <ErrorState what="список MCP" onRetry={onRetry}/> : null}
    {mcp?.state === 'ok' && !servers.length ? <Text accessibilityLiveRegion="polite" style={s.text}>{MCP_EMPTY}</Text> : null}
    {mcp?.state === 'ok' && servers.length ? <View style={s.list}>
      {grouped ? groups.map(group => <View key={group.id}><Text accessibilityRole="header" style={s.group}>{group.title}</Text>{group.servers.map(row)}</View>) : servers.map(row)}
    </View> : null}
  </Sheet>;
}
const s = StyleSheet.create({
  list: {marginHorizontal: -16}, group: {fontSize: 13, lineHeight: 18, fontWeight: '600', color: palette.muted, paddingHorizontal: 16, paddingTop: 10},
  text: {fontSize: 15, lineHeight: 22, color: palette.muted, paddingVertical: 12, textAlign: 'center'},
  skeleton: {gap: 12, paddingVertical: 8}, skeletonRow: {height: 44, borderRadius: 8, backgroundColor: palette.sunken},
});
