import React, {useState} from 'react';
import {PixelRatio, StyleSheet, Text, View} from 'react-native';
import {invalidate} from '../../../api';
import {errorText} from '../../../native';
import {animateLayout} from '../../../motion';
import {palette} from '../../../theme';
import {roleForbidden} from '../../../gora/device-access';
import {approvalRows, REVOKE_ALL_FROM, type Approval} from '../../../gora/settings/mcp-rules';
import type {McpOverview} from '../../../gora/contracts';
import {rpc} from '../../../gora/settings/rpc';
import {Button, Sheet, StateView, useToast} from '../../../ui';
import {SectionLabel} from '../../../components/Rows';
import {ActionRow, Note, ReadOnlyLine, useLink, useSettingsAccess} from '../kit';

/**
 * C27 «Серверы из плагинов»: a server that came with a plugin runs a command on the server; the owner sees the command and allows it.
 * There is no «Отклонить»: the server has no refusal, a pending server stays pending until it is decided. No «Разрешить все»:
 * a decision is made looking at the command.
 */
export function PluginApprovalsSheet({visible, overview, onClose, onChanged}: {visible: boolean; overview: McpOverview | null; onClose: () => void; onChanged: () => void}) {
  const toast = useToast(), link = useLink(), {access} = useSettingsAccess();
  const [busy, setBusy] = useState<string | null>(null), [decided, setDecided] = useState<Record<string, 'approved' | 'revoked'>>({});
  const rows = approvalRows(overview);
  const pending = rows.pending.filter(item => decided[item.id] !== 'approved'), approved = [...rows.approved, ...rows.pending.filter(item => decided[item.id] === 'approved')].filter(item => decided[item.id] !== 'revoked');
  const can = access.canWrite('settings') && !link.offline, large = PixelRatio.getFontScale() >= 1.3;
  const act = async (item: Approval | null, run: () => Promise<unknown>, apply: () => void, done: string) => {
    setBusy(item?.id ?? 'all');
    try {await run(); animateLayout(); apply(); invalidate('mcp'); onChanged(); toast.show(done, 'success');}
    catch (error) {toast.show(roleForbidden(error) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(error), 'error');}
    finally {setBusy(null);}
  };
  const approve = (item: Approval) => void act(item, () => rpc('claudeSettings.approvePluginMcpServer', {identifier: item.id}), () => setDecided(previous => ({...previous, [item.id]: 'approved'})), 'Разрешено');
  const revoke = (item: Approval) => void act(item, () => rpc('claudeSettings.revokePluginMcpServer', {identifier: item.id}), () => setDecided(previous => ({...previous, [item.id]: 'revoked'})), 'Отозвано');
  const revokeAll = () => {
    const sources = [...new Set(approved.map(item => item.source))];
    void act(null, async () => {for (const source of sources) await rpc('claudeSettings.revokeAllPluginMcpServers', {pluginSource: source});}, () => setDecided(previous => ({...previous, ...Object.fromEntries(approved.map(item => [item.id, 'revoked' as const]))})), 'Отозвано');
  };
  const row = (item: Approval, action: React.ReactNode) => <View key={item.id} style={[st.row, large && st.column]}>
    <View style={st.text}><Text style={st.name}>{item.name}</Text><Text numberOfLines={3} style={st.line}>{item.line}</Text></View>{action}
  </View>;
  return <Sheet visible={visible} onClose={onClose} title="Серверы из плагинов">
    {!pending.length && !approved.length ? <StateView icon="check-circle" title="Все серверы из плагинов решены"/> : null}
    {pending.length ? <View><SectionLabel title="Ждут одобрения"/>
      {pending.map(item => row(item, access.canWrite('settings') ? <Button title="Разрешить" size="sm" loading={busy === item.id} disabled={!can || busy !== null} onPress={() => approve(item)}/> : null))}</View> : null}
    {approved.length ? <View><SectionLabel title="Разрешены"/>
      {approved.map(item => row(item, access.canWrite('settings') ? <Button title="Отозвать" size="sm" variant="ghost" loading={busy === item.id} disabled={!can || busy !== null} onPress={() => revoke(item)}/> : null))}
      {approved.length > REVOKE_ALL_FROM && access.canWrite('settings') ? <ActionRow title="Отозвать все" disabled={!can || busy !== null} onPress={revokeAll}/> : null}</View> : null}
    {!access.canWrite('settings') ? <ReadOnlyLine/> : null}
    {link.offline ? <Note text="Нужна связь с сервером"/> : null}
  </Sheet>;
}
const st = StyleSheet.create({
  row: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line}, column: {flexDirection: 'column', alignItems: 'flex-start'},
  text: {flex: 1, minWidth: 0}, name: {fontSize: 16, lineHeight: 21, color: palette.ink}, line: {fontSize: 13.5, lineHeight: 18, color: palette.muted},
});
