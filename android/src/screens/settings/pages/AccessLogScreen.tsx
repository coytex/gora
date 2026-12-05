import React, {useState} from 'react';
import {PixelRatio, StyleSheet, Text, View} from 'react-native';
import {useResource} from '../../../api';
import {rpcPath} from '../../../native';
import {useScreenActive} from '../../../nav';
import type {AuditEntry} from '../../../gora/contracts';
import {read} from '../../../gora/settings/access';
import {LOG_CAPPED, LOG_EMPTY, LOG_FILTERS, actorLine, auditSentence, canShowMore, clock, logCapped, logSections, nextLogLimit, type LogFilter} from '../../../gora/settings/devices';
import {useDevices} from '../../../gora/settings/use-devices';
import {useSession} from '../../../gora/session';
import {palette} from '../../../theme';
import {Chip, ChipRow, Icon, ResourceView} from '../../../ui';
import {ListSkeleton} from '../../../components/Skeleton';
import {SectionLabel} from '../../../components/Rows';
import {ActionRow, SettingsPage, useGuard, useSettingsAccess} from '../kit';
import {Pressable} from 'react-native';

/**
 * C08 «Журнал доступа»: who changed what in access, by day, newest first. Read only. From a device page it is filtered to that device
 * (a pill with its name takes the filter off). «Показать ещё» raises the limit 50 → 100 → 500 (the server has no cursor yet).
 */
export function AccessLogScreen({deviceId, deviceName}: {deviceId?: string; deviceName?: string} = {}) {
  const active = useScreenActive(), session = useSession(), {can} = useSettingsAccess(), readable = can(read('devices'));
  const [filter, setFilter] = useState<LogFilter>('all'), [limit, setLimit] = useState(50), [device, setDevice] = useState<string | null>(deviceId ?? null);
  const log = useResource<AuditEntry[]>(readable ? rpcPath('runtime.access.audit', {limit}) : null, {active, topics: ['devices']});
  const {devices} = useDevices(readable, active);
  const guard = useGuard(read('devices'), 'Журнал доступа', 'devices');
  if (guard) return guard;
  const names = new Map((devices?.active ?? []).concat(devices?.revoked ?? []).map(row => [row.id, row.label]));
  const nameOf = (id: string | null | undefined) => (id ? names.get(id) ?? null : null);
  const entries = log.data ?? [];
  const sections = logSections(entries, filter, device);
  const large = PixelRatio.getFontScale() >= 1.3;
  return <SettingsPage title="Журнал доступа" onRefresh={() => void log.reload()} refreshing={log.refreshing}>
    <ResourceView res={log} what="журнал" section="Журнал доступа" skeleton={<ListSkeleton count={6} rowHeight={56}/>} isEmpty={() => false}>
      {() => <>
        {device ? <View style={st.pillRow}><Pressable accessibilityRole="button" accessibilityLabel={`${deviceName ?? nameOf(device) ?? 'Устройство'}. Показать весь журнал`} onPress={() => setDevice(null)} style={st.pill}>
          <Text numberOfLines={1} style={st.pillText}>{deviceName ?? nameOf(device) ?? 'Устройство'}</Text><Icon name="close" size={14} color={palette.muted}/></Pressable></View> : null}
        <View style={st.chips}><ChipRow>{LOG_FILTERS.map(item => <Chip key={item.value} label={item.label} selected={filter === item.value} onPress={() => setFilter(item.value)}/>)}</ChipRow></View>
        {!sections.length ? <Text style={st.empty}>{LOG_EMPTY}</Text> : sections.map(section => <View key={section.title}>
          <SectionLabel title={section.title}/>
          {section.entries.map((entry, index) => <View key={entry.id} accessible accessibilityLabel={`${clock(entry.at)}. ${auditSentence(entry, nameOf)}`} style={[st.row, index > 0 && st.rowLine, large && st.rowColumn]}>
            <Text style={st.time}>{clock(entry.at)}</Text>
            <View style={st.grow}><Text style={st.sentence}>{auditSentence(entry, nameOf)}</Text>{actorLine(entry, nameOf, session.identity?.deviceId) ? <Text style={st.actor}>{actorLine(entry, nameOf, session.identity?.deviceId)}</Text> : null}</View>
          </View>)}
        </View>)}
        {canShowMore(entries.length, limit) ? <ActionRow title="Показать ещё" onPress={() => setLimit(nextLogLimit(limit))}/> : null}
        {logCapped(entries.length, limit) ? <Text style={st.empty}>{LOG_CAPPED}</Text> : null}
      </>}
    </ResourceView>
  </SettingsPage>;
}
const st = StyleSheet.create({
  grow: {flex: 1, minWidth: 0},
  pillRow: {paddingHorizontal: 16, paddingTop: 8, flexDirection: 'row'},
  pill: {flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, paddingHorizontal: 12, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.lineStrong, maxWidth: '100%'},
  pillText: {fontSize: 13.5, color: palette.ink, flexShrink: 1},
  chips: {paddingTop: 4},
  row: {flexDirection: 'row', gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 10},
  rowLine: {borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  rowColumn: {flexDirection: 'column', gap: 2},
  time: {width: 48, fontSize: 12.5, lineHeight: 20, color: palette.muted, fontVariant: ['tabular-nums']},
  sentence: {fontSize: 15, lineHeight: 20, color: palette.ink},
  actor: {fontSize: 12.5, lineHeight: 17, color: palette.muted, marginTop: 1},
  empty: {fontSize: 14, lineHeight: 19, color: palette.muted, paddingHorizontal: 16, paddingVertical: 16},
});
