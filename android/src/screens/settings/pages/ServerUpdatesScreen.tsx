import React, {useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {useResource} from '../../../api';
import {errorText, rpcPath} from '../../../native';
import {useScreenActive} from '../../../nav';
import {invalidate} from '../../../api';
import type {ServerUpdates} from '../../../gora/contracts';
import {roleForbidden} from '../../../gora/device-access';
import {isOwner, read} from '../../../gora/settings/access';
import {CHANNEL_TITLES, SERVER_CHANNEL_NOTE, SERVER_UPDATES_EMPTY, SERVER_UPDATES_OWNER, releaseGroups, serverSubtitle} from '../../../gora/settings/server-updates';
import {rpc} from '../../../gora/settings/rpc';
import {palette} from '../../../theme';
import {ActionSheet, HairRow, Pill, ResourceView, useToast} from '../../../ui';
import {ListSkeleton} from '../../../components/Skeleton';
import {SectionLabel} from '../../../components/Rows';
import {InfoRow, NavRow, NEEDS_LINK, Note, Section, SettingsPage, useGuard, useLink} from '../kit';

/**
 * C54 «Обновления на сервере»: the builds this server hands out, newest first, by product, with a word on each (latest, signature not
 * verified, does not fit this server) and the channel it offers to the connected apps; only the owner changes the channel.
 */
export function ServerUpdatesScreen() {
  const active = useScreenActive(), toast = useToast(), link = useLink();
  const updates = useResource<ServerUpdates>(rpcPath('updates.list', {}), {active});
  const [menu, setMenu] = useState(false);
  const guard = useGuard(read('settings'), 'Обновления на сервере', 'settings');
  if (guard) return guard;
  const owner = isOwner() && !link.offline;
  const setChannel = async (channel: 'stable' | 'beta') => {
    const before = updates.data;
    updates.setData(value => value ? {...value, channel} : value);
    try {await rpc('updates.setChannel', {channel}); invalidate('summary');}
    catch (failure) {updates.setData(() => before); toast.show(roleForbidden(failure) ? 'Недостаточно прав: канал меняет владелец' : errorText(failure), 'error');}
  };
  return <SettingsPage title="Обновления на сервере" subtitle={serverSubtitle(updates.data)} onRefresh={() => void updates.reload()} refreshing={updates.refreshing}>
    <ResourceView res={updates} what="сборки" section="Обновления на сервере" skeleton={<ListSkeleton count={4} rowHeight={60}/>} isEmpty={() => false}>
      {data => <>
        <Section note={SERVER_CHANNEL_NOTE}>
          {owner ? <NavRow first icon="cloud" title="Канал раздачи на сервере" line={CHANNEL_TITLES[data.channel]} onPress={() => setMenu(true)}/>
            : <InfoRow first icon="cloud" title="Канал раздачи на сервере" line={link.offline ? NEEDS_LINK : CHANNEL_TITLES[data.channel]}/>}
        </Section>
        {!owner && !link.offline ? <Note text={SERVER_UPDATES_OWNER}/> : null}
        {!data.releases.length ? <Text style={st.empty}>{SERVER_UPDATES_EMPTY}</Text> : releaseGroups(data).map(group => <View key={group.title}>
          <SectionLabel title={group.title}/>
          {group.releases.map((release, index) => <HairRow key={release.key} first={index === 0} title={release.title} line={release.line} lines={2} lineLines={2} label={`${release.title}. ${release.line}${release.pills.length ? `. ${release.pills.map(pill => pill.label).join(', ')}` : ''}`}
            trailing={release.pills.length ? <View style={st.pills}>{release.pills.map(pill => <Pill key={pill.label} label={pill.label} tone={pill.tone}/>)}</View> : undefined}/>)}
        </View>)}
        <ActionSheet visible={menu} onClose={() => setMenu(false)} title="Канал раздачи на сервере" actions={(['stable', 'beta'] as const).map(channel => ({label: CHANNEL_TITLES[channel], selected: data.channel === channel, onPress: () => {setMenu(false); if (data.channel !== channel) void setChannel(channel);}}))}/>
      </>}
    </ResourceView>
  </SettingsPage>;
}
const st = StyleSheet.create({
  pills: {alignItems: 'flex-end', maxWidth: 150, gap: 2},
  empty: {fontSize: 14, lineHeight: 19, color: palette.muted, paddingHorizontal: 16, paddingVertical: 16},
});
