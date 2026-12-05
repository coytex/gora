import React, {useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {useResource} from '../../../api';
import {appVersion, rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import type {ServerUpdates} from '../../../gora/contracts';
import {read} from '../../../gora/settings/access';
import {serverUpdatesLine} from '../../../gora/settings/server-updates';
import {procedureMissing} from '../../../gora/capabilities';
import {updates, useUpdate} from '../../../gora/update';
import {palette} from '../../../theme';
import {AiMarkTile} from '../../../components/AiMark';
import {UpdateScreen} from '../UpdateScreen';
import {NavRow, Section, SettingsPage, useLink, useSettingsAccess} from '../kit';
import {ServerUpdatesScreen} from './ServerUpdatesScreen';
import {SupportSheet} from './SupportSheet';

/** The line under «Обновления приложения»: the version on offer, «Установлена последняя версия», or why it is not known. */
export function updateRowLine(input: {offered: string | null; failed: boolean; offline: boolean; checking: boolean; upToDate: boolean}): {text: string; tone: 'muted' | 'accent' | 'warning'} {
  if (input.offered) return {text: `Доступна ${input.offered}`, tone: 'accent'};
  if (input.upToDate) return {text: 'Установлена последняя версия', tone: 'muted'};
  if (input.failed) return {text: 'Не удалось проверить', tone: 'warning'};
  if (input.offline) return {text: 'Не удалось проверить без связи', tone: 'muted'};
  return {text: input.checking ? 'Проверяем…' : '…', tone: 'muted'};
}

/** C52 «О Gora»: the version, the update of the app, the update status of the server, the sheet of support facts. */
export function AboutScreen({openSupport = false}: {openSupport?: boolean} = {}) {
  const nav = useNav(), active = useScreenActive(), update = useUpdate(), link = useLink(), {can} = useSettingsAccess(), version = appVersion();
  const showServer = can(read('settings'));
  const server = useResource<ServerUpdates>(showServer ? rpcPath('updates.list', {}) : null, {active});
  const serverHidden = !!server.forbidden || (!!server.code && (procedureMissing({code: server.code}) || server.code === 'NOT_IMPLEMENTED'));
  const [support, setSupport] = useState(openSupport);
  const s = update.state, offered = s.available && s.state !== 'upToDate' ? s.available.version : null;
  const app = updateRowLine({offered, failed: !!update.error, offline: link.offline, checking: s.state === 'checking', upToDate: s.state === 'upToDate' && !offered});
  const serverLine = server.data ? serverUpdatesLine(server.data) : server.loading ? '…' : 'Не удалось проверить';
  return <SettingsPage title="О Gora">
    <View style={st.hero}>
      <AiMarkTile size={48}/>
      <View style={st.grow}><Text style={st.name}>Gora Mobile</Text><Text style={st.version}>{version.name ? `${version.name}${version.code ? ` · сборка ${version.code}` : ''}` : '–'}</Text></View>
    </View>
    <Section>
      {updates.available() ? <NavRow first icon="download" title="Обновления приложения" line={app.text} tone={app.tone} onPress={() => nav.push(<UpdateScreen/>)}/> : null}
      {showServer && !serverHidden ? <NavRow first={!updates.available()} icon="cloud" title="Обновления на сервере" line={serverLine} onPress={() => nav.push(<ServerUpdatesScreen/>)}/> : null}
      <NavRow first={!updates.available() && (!showServer || serverHidden)} icon="file-text" title="Сведения для поддержки" onPress={() => setSupport(true)}/>
    </Section>
    <SupportSheet visible={support} onClose={() => setSupport(false)}/>
  </SettingsPage>;
}
const st = StyleSheet.create({
  grow: {flex: 1, minWidth: 0},
  hero: {flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 20},
  name: {fontSize: 20, lineHeight: 26, fontWeight: '600', color: palette.ink},
  version: {fontSize: 13.5, lineHeight: 19, color: palette.muted, marginTop: 1},
});
