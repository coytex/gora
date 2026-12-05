import React, {useEffect, useRef, useState} from 'react';
import {PixelRatio, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {MAC_STATUS, SCOPE_LABEL, activityLine, clockText, macActivityPath, macFailureText, macSummary, resultTone, stopMac, stopText, type MacActivity, type MacStatus} from '../../gora/mac';
import {read, write} from '../../gora/settings/access';
import {MAC_LOG_EMPTY, MAC_LOG_MAX, MAC_LOG_STEP, MAC_OLD_SERVER, MAC_ONLY_ON_MAC, resultWord, stopReason, stopToast} from '../../gora/settings/security';
import {PROCEDURE_MISSING} from '../../gora/capabilities';
import {useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {Button, Icon, Pill, StateView, useToast} from '../../ui';
import {ListSkeleton} from '../../components/Skeleton';
import {SectionLabel} from '../../components/Rows';
import {ActionRow, Note, SettingsPage, useGuard, useLink, useSettingsAccess} from './kit';

/**
 * C50 «Доступ ИИ к Mac»: whether the Mac is connected and until when, what the AI did there, and «Остановить ИИ на Mac», which stops at
 * once without a dialog (the safe direction, needed in a hurry). Turning access on is only possible on the Mac itself.
 */
export function MacScreen() {
  const active = useScreenActive(), toast = useToast(), link = useLink(), {can} = useSettingsAccess(), readMac = can(read('mac'));
  const [limit, setLimit] = useState(MAC_LOG_STEP), [stopping, setStopping] = useState<'idle' | 'busy' | 'done'>('idle');
  const doneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {if (doneTimer.current) clearTimeout(doneTimer.current);}, []);
  const status = useResource<MacStatus>(readMac ? MAC_STATUS : null, {active, poll: 10_000, topics: ['mac'], cache: false});
  const activity = useResource<{available: boolean; entries: MacActivity[]}>(readMac ? macActivityPath(limit) : null, {active, poll: 15_000, topics: ['mac'], cache: false});
  const guard = useGuard(read('mac'), 'Доступ ИИ к Mac', 'mac');
  if (guard) return guard;
  const large = PixelRatio.getFontScale() >= 1.3;
  const summary = macSummary(status.data), entries = activity.data?.entries ?? [];
  const missing = (res: {status: number; code?: string}) => res.status === 404 || res.code === PROCEDURE_MISSING;
  const reason = status.data ? stopReason({available: status.data.available, standing: summary.standing, grants: summary.grants, devices: status.data.devices?.length ?? 0, offline: link.offline, stopping: stopping === 'busy'}) : null;
  const stop = async () => {
    setStopping('busy');
    try {
      const result = await stopMac();
      toast.show(stopToast(result, stopText(result)), 'success'); invalidate('mac');
      setStopping('done'); doneTimer.current = setTimeout(() => setStopping('idle'), 1500);
    } catch (failure) {toast.show(macFailureText(failure), 'error'); setStopping('idle');}
  };
  const reload = () => {void status.reload(); void activity.reload();};
  return <SettingsPage title="Доступ ИИ к Mac" onRefresh={reload} refreshing={status.refreshing || activity.refreshing}>
    {status.error && !status.data ? <StateView icon="alert" title="Не удалось узнать, что с Mac" detail={missing(status) ? MAC_OLD_SERVER : status.error} action={<Button title="Повторить" variant="secondary" onPress={reload}/>}/>
      : !status.data ? <ListSkeleton count={2} rowHeight={72}/>
      : <>
        <View accessible accessibilityLabel={`${summary.title}. ${summary.detail}`} style={st.state}>
          <Icon name="laptop" size={22} color={summary.connected ? palette.accent : palette.muted} strokeWidth={1.7}/>
          <View style={st.grow}>
            <Text style={st.title}>{summary.title}</Text><Text style={st.detail}>{summary.detail}</Text>
            {summary.scopes.length ? <View style={st.pills}>{summary.scopes.map(scope => <Pill key={scope} label={SCOPE_LABEL[scope] ?? scope} tone="warning"/>)}</View> : null}
            {summary.grants ? <Text style={st.detail}>{`Действует разрешений: ${summary.grants}`}</Text> : null}
          </View>
        </View>
        {can(write('mac')) ? <View style={st.stop}>
          <Button title={stopping === 'busy' ? 'Останавливаем…' : stopping === 'done' ? 'Остановлено' : 'Остановить ИИ на Mac'} icon={stopping === 'done' ? 'check' : undefined} variant="danger" size="lg" loading={stopping === 'busy'} disabled={!!reason || stopping === 'busy'} onPress={() => void stop()}/>
          {reason ? <Text style={st.reason}>{reason}</Text> : null}
        </View> : null}
        <Note text={MAC_ONLY_ON_MAC}/>
      </>}
    <SectionLabel title="Что делал ИИ на Mac"/>
    {activity.error && !activity.data ? <Text style={st.empty}>{missing(activity) ? MAC_OLD_SERVER : activity.error}</Text>
      : !activity.data ? <ListSkeleton count={4} rowHeight={52}/>
      : !entries.length ? <Text style={st.empty}>{MAC_LOG_EMPTY}</Text>
      : <>
        {entries.map((entry, index) => {
          const line = activityLine(entry);
          return <View key={entry.id} accessible accessibilityLabel={`${clockText(entry.at)}. ${line.title}. ${resultWord(entry.result)}`} style={[st.row, index > 0 && st.rowLine, large && st.rowColumn]}>
            <Text style={st.time}>{clockText(entry.at)}</Text>
            <View style={st.grow}><Text style={st.rowTitle}>{line.title}</Text>{line.detail ? <Text numberOfLines={2} style={st.rowDetail}>{line.detail}</Text> : null}</View>
            <Pill label={resultWord(entry.result)} tone={resultTone(entry.result)}/>
          </View>;
        })}
        {entries.length >= limit && limit < MAC_LOG_MAX ? <ActionRow title="Показать ещё" onPress={() => setLimit(value => Math.min(MAC_LOG_MAX, value + MAC_LOG_STEP))}/> : null}
      </>}
  </SettingsPage>;
}
const st = StyleSheet.create({
  grow: {flex: 1, minWidth: 0},
  state: {flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8},
  title: {fontSize: 18, lineHeight: 24, fontWeight: '600', color: palette.ink},
  detail: {fontSize: 13.5, lineHeight: 19, color: palette.muted, marginTop: 2},
  pills: {flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 6},
  stop: {paddingHorizontal: 16, paddingTop: 8, gap: 6},
  reason: {fontSize: 13, lineHeight: 18, color: palette.muted},
  empty: {fontSize: 14, lineHeight: 19, color: palette.muted, paddingHorizontal: 16, paddingVertical: 12},
  row: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingHorizontal: 16, paddingVertical: 8},
  rowLine: {borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  rowColumn: {flexDirection: 'column', alignItems: 'flex-start', gap: 2},
  time: {width: 72, fontSize: 12.5, color: palette.muted, fontVariant: ['tabular-nums']},
  rowTitle: {fontSize: 15, lineHeight: 20, color: palette.ink},
  rowDetail: {fontSize: 12.5, lineHeight: 17, color: palette.muted},
});
