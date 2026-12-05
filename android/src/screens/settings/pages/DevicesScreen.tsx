import React, {useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {useNav, useScreenActive} from '../../../nav';
import {read} from '../../../gora/settings/access';
import {deviceLine, lastAuditLine, shortDate, type DeviceRow} from '../../../gora/settings/devices';
import {useDevices} from '../../../gora/settings/use-devices';
import {palette} from '../../../theme';
import {HairRow, Icon, NoAccess, ResourceView} from '../../../ui';
import {ListSkeleton} from '../../../components/Skeleton';
import {NavRow, Note, Section, SettingsPage, useSettingsAccess} from '../kit';
import {AccessLogScreen} from './AccessLogScreen';
import {DeviceScreen} from './DeviceScreen';

const THIS_PHONE_ROW: DeviceRow = {id: '', label: 'Этот телефон', kind: 'smartphone', preset: null, permissions: null, online: true, current: true, lastSeenAt: null, createdAt: null, revokedAt: null};

/**
 * C06 «Устройства»: this phone first, the other devices with their role and presence, the revoked ones folded, the access log. A role
 * without «Устройства» sees the no-access state and still one row, «Этот телефон», which opens the reduced page that can disconnect it.
 */
export function DevicesScreen() {
  const nav = useNav(), active = useScreenActive(), {can} = useSettingsAccess();
  const open = can(read('devices'));
  const {devices, source} = useDevices(open, active);
  const [folded, setFolded] = useState(true);
  const blocked = !open || !!source.forbidden;
  const self = devices?.active.find(row => row.current) ?? THIS_PHONE_ROW;
  const others = devices?.active.filter(row => !row.current) ?? [];
  return <SettingsPage title="Устройства" onRefresh={() => void source.reload()}>
    {blocked ? <>
      <NoAccess area="devices" section="Устройства"/>
      <Section><NavRow first icon="smartphone" title="Этот телефон" onPress={() => nav.push(<DeviceScreen self/>)}/></Section>
    </> : <ResourceView res={source} what="устройства" section="Устройства" skeleton={<ListSkeleton count={3} rowHeight={60}/>} isEmpty={() => false}>
      {data => <>
        <Section title="Этот телефон">
          <HairRow first icon="smartphone" title={`${self.label}${self.label === 'Этот телефон' ? '' : ' (этот телефон)'}`} line={deviceLine(self)} lines={2} lineLines={2} chevron onPress={() => nav.push(<DeviceScreen deviceId={self.id || undefined} self/>)}/>
        </Section>
        <Section title="Другие устройства">
          {others.map((row, index) => <HairRow key={row.id} first={index === 0} icon={row.kind} title={row.label} line={deviceLine(row)} lines={2} lineLines={2} chevron
            leading={<View><Icon name={row.kind} size={22} color={palette.muted} strokeWidth={1.7}/>{row.online ? <View style={st.presence}/> : null}</View>} onPress={() => nav.push(<DeviceScreen deviceId={row.id}/>)}/>)}
          {!others.length ? <Note text="Других устройств нет."/> : null}
        </Section>
        {data.revoked.length ? <Section>
          <HairRow first title={`Отозванные · ${data.revoked.length}`} trailing={<View style={folded ? undefined : st.flip}><Icon name="chevron-down" size={18} color={palette.subtle}/></View>} onPress={() => setFolded(value => !value)} label={`Отозванные · ${data.revoked.length}. ${folded ? 'Показать' : 'Скрыть'}`}/>
          {!folded ? data.revoked.map(row => <View key={row.id} style={st.dim}><HairRow icon={row.kind} title={row.label} line={row.revokedAt ? `отозвано ${shortDate(row.revokedAt)}` : 'отозвано'}/></View>) : null}
        </Section> : null}
        <Section>
          <NavRow first icon="list" title="Журнал доступа" line={lastAuditLine(data.audit)} onPress={() => nav.push(<AccessLogScreen/>)}/>
        </Section>
        {!data.detailed ? <Text style={st.note}>Этот сервер не сообщает роли устройств: изменить их можно в Gora на компьютере.</Text> : null}
      </>}
    </ResourceView>}
  </SettingsPage>;
}
const st = StyleSheet.create({
  presence: {position: 'absolute', right: -3, top: -3, width: 8, height: 8, borderRadius: 4, backgroundColor: palette.accent, borderWidth: 1.5, borderColor: palette.bg},
  dim: {opacity: .55}, flip: {transform: [{rotate: '180deg'}]},
  note: {fontSize: 13, lineHeight: 18, color: palette.muted, paddingHorizontal: 16, paddingTop: 8},
});
