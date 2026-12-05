import React, {useEffect, useRef, useState} from 'react';
import {Platform, StyleSheet, Text, View} from 'react-native';
import {useResource} from '../../../api';
import {Native, appVersion, errorText, rpcPath} from '../../../native';
import {useSession} from '../../../gora/session';
import {roleFromWhoami} from '../../../gora/device-access';
import {SUPPORT_NOTE, supportRows, supportText} from '../../../gora/settings/server';
import {palette} from '../../../theme';
import {HairRow, Icon, LinkButton, Sheet, useToast} from '../../../ui';

const androidLine = () => {
  const constants = (Platform as {constants?: {Release?: string; Model?: string}}).constants;
  return [constants?.Release, constants?.Model].filter(Boolean).join(', ') || null;
};

/**
 * C03 «Сведения для поддержки»: the numbers and versions a person reads out when asking for help, in one sheet. A tap copies one value
 * (the full id, the screen shows its first 8 characters), «Скопировать всё» copies a block of «ключ: значение». No key, token or password.
 */
export function SupportSheet({visible, onClose}: {visible: boolean; onClose: () => void}) {
  const toast = useToast(), session = useSession(), version = appVersion();
  const whoami = useResource<{protocolVersion?: number; role?: unknown}>(visible ? rpcPath('runtime.whoami') : null, {cache: false});
  const system = useResource<{version?: string}>(visible ? rpcPath('debug.getSystemInfo', {}) : null, {cache: false});
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {if (timer.current) clearTimeout(timer.current);}, []);
  const identity = session.identity;
  const rows = supportRows({
    serverId: identity?.serverId, profileId: identity?.profileId, deviceId: identity?.deviceId, protocol: whoami.data?.protocolVersion ?? null, app: version.name, build: version.code,
    server: system.data?.version ?? null, role: roleFromWhoami(whoami.data)?.preset ?? null, android: androidLine(),
  }).map(row => row.copy === null && (row.key === 'protocol' || row.key === 'serverVersion') && (whoami.loading || system.loading) ? {...row, value: '…'} : row);
  const copy = (key: string, text: string) => {
    void Native.copyText(text).then(() => {
      setCopied(key); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => setCopied(null), 1500);
      toast.show('Скопировано', 'success');
    }).catch(failure => toast.show(errorText(failure), 'error'));
  };
  return <Sheet visible={visible} onClose={onClose} title="Сведения для поддержки" fixedHeight header={<View style={st.head}><LinkButton title={copied === 'all' ? 'Скопировано' : 'Скопировать всё'} onPress={() => copy('all', supportText(rows))}/></View>}>
    {rows.map((row, index) => <HairRow key={row.key} first={index === 0} title={row.title} line={row.value} lines={2} lineLines={3} label={`${row.title}: ${row.value}`}
      trailing={row.copy ? <Icon name={copied === row.key ? 'check' : 'copy'} size={18} color={copied === row.key ? palette.success : palette.subtle}/> : undefined} onPress={row.copy ? () => copy(row.key, row.copy!) : undefined}/>)}
    <Text style={st.note}>{SUPPORT_NOTE}</Text>
  </Sheet>;
}
const st = StyleSheet.create({
  head: {alignItems: 'flex-end', paddingHorizontal: 16, paddingBottom: 4},
  note: {fontSize: 13, lineHeight: 18, color: palette.muted, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8},
});
