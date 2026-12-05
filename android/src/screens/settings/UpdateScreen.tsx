import React, {useEffect, useRef, useState} from 'react';
import {Alert, Animated, StyleSheet, Text, View} from 'react-native';
import {whenLabel} from '../../gora/life';
import {errorText} from '../../native';
import {formatSize, notesFor, primaryAction, statusLine, useUpdate} from '../../gora/update';
import {updateErrorText, updateText} from '../../gora/update-strings';
import {palette} from '../../theme';
import {ActionSheet, Button, Notice} from '../../ui';
import {ActionRow, NavRow, Note, Section, SettingsPage, SwitchRow} from './kit';

const T = (key: Parameters<typeof updateText>[0], vars?: Record<string, string | number>) => updateText(key, vars);
const failureText = (code: string) => updateErrorText(code) ?? errorText(code);
export const UP_TO_DATE = 'Установлена последняя версия';
export const STORE_ONLY = 'Этот вариант Gora обновляется через магазин';
export const CHANNEL_NOTE = 'Бета выходит раньше и может быть нестабильной';

/** The bar of the download: it grows with `scaleX` from its left edge, never by width. */
function Bar({value}: {value: number}) {
  const scale = useRef(new Animated.Value(value)).current;
  useEffect(() => {Animated.timing(scale, {toValue: value, duration: 180, useNativeDriver: true}).start();}, [value, scale]);
  return <View accessibilityRole="progressbar" accessibilityValue={{min: 0, max: 100, now: Math.round(value * 100)}} style={st.track}><Animated.View style={[st.fill, {transform: [{scaleX: scale}], transformOrigin: 'left center'}]}/></View>;
}

/**
 * C53 «Обновления»: the build on offer with what is new, one button for the state of the download, the channel of the app, «Проверить
 * обновления», the two switches of automatic download. Safety (the signature) is checked by the app before it installs; the page only
 * speaks when the check fails. «Позже» and «Пропустить» are gone: Back is the same, the banner does not repeat a version.
 */
export function UpdateScreen() {
  const up = useUpdate();
  const [channelMenu, setChannelMenu] = useState(false);
  const s = up.state, info = s.available, action = primaryAction(s), notes = notesFor(info);

  // The system settings page for installs opened: the hook continues the install when the owner comes back and allowed it.
  useEffect(() => {
    if (!up.permissionNeeded) return;
    Alert.alert(T('permissionTitle'), T('permissionText'), [
      {text: T('later'), style: 'cancel', onPress: up.dismissPermission},
      {text: T('openSettings'), onPress: () => void up.openInstallSettings()},
    ], {cancelable: true, onDismiss: up.dismissPermission});
  }, [up.permissionNeeded]); // eslint-disable-line react-hooks/exhaustive-deps

  const unsupported = s.state === 'unsupported';
  const offered = !!info && !unsupported && s.state !== 'upToDate';
  return <SettingsPage title={T('title')}>
    {up.error ? <View style={st.pad}><Notice tone="error" text={failureText(up.error)}/></View> : null}
    {unsupported && !s.error ? <Note text={STORE_ONLY}/> : null}
    {offered ? <View style={st.offer}>
      <Text accessibilityRole="header" style={st.title}>{`Доступна версия ${info!.version}${info!.size ? ` · ${formatSize(info!.size)}` : ''}`}</Text>
      {notes.length ? <View style={st.notes}><Text style={st.notesTitle}>{T('whatsNew')}</Text>{notes.map((line, index) => <Text key={index} style={st.note}>{`• ${line}`}</Text>)}</View> : null}
      {s.state === 'downloading' ? <Bar value={s.progress}/> : null}
      {s.state !== 'available' ? <Text style={st.status}>{statusLine(s, whenLabel)}</Text> : null}
      {action === 'download' ? <Button title={T('download')} size="lg" loading={up.busy} onPress={() => void up.download()}/> : null}
      {action === 'cancel' ? <Button title="Отменить" variant="secondary" size="lg" onPress={() => void up.cancel()}/> : null}
      {action === 'install' ? <Button title={T('install')} size="lg" loading={up.busy} onPress={() => void up.install()}/> : null}
      {s.state === 'installing' ? <Button title={T('installing')} variant="secondary" size="lg" loading disabled onPress={() => {}}/> : null}
    </View> : !unsupported && !up.error ? <Text style={st.status2}>{s.state === 'checking' ? T('checking') : UP_TO_DATE}</Text> : null}

    <Section title={T('version')}>
      <NavRow first icon="sliders" title="Канал приложения" line={s.channel === 'stable' ? T('channelStable') : T('channelBeta')} onPress={() => setChannelMenu(true)}/>
      <ActionRow title={s.state === 'checking' ? T('checking') : T('check')} line={statusLine(offered ? {...s, state: 'idle'} : s, whenLabel)} disabled={up.busy || s.state === 'checking' || s.state === 'downloading'} onPress={() => void up.check()}/>
    </Section>
    <Note text={CHANNEL_NOTE}/>

    <Section title="Автоматически">
      <SwitchRow first icon="download" title={T('autoDownload')} value={s.auto} onChange={value => void up.setPrefs({auto: value})}/>
      <SwitchRow icon="wifi" title={T('wifiOnly')} value={s.wifiOnly} disabled={!s.auto} onChange={value => void up.setPrefs({wifiOnly: value})}/>
    </Section>
    <ActionSheet visible={channelMenu} onClose={() => setChannelMenu(false)} title="Канал приложения" actions={(['stable', 'beta'] as const).map(value => ({
      label: value === 'stable' ? T('channelStable') : T('channelBeta'), selected: s.channel === value, onPress: () => {setChannelMenu(false); void up.setPrefs({channel: value});},
    }))}/>
  </SettingsPage>;
}

const st = StyleSheet.create({
  pad: {paddingHorizontal: 16, paddingTop: 12},
  offer: {gap: 12, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8},
  title: {fontSize: 18, lineHeight: 24, fontWeight: '600', color: palette.ink},
  notes: {gap: 4},
  notesTitle: {fontSize: 13, fontWeight: '600', color: palette.muted},
  note: {fontSize: 15, lineHeight: 21, color: palette.ink},
  status: {fontSize: 13.5, lineHeight: 19, color: palette.muted},
  status2: {fontSize: 16, lineHeight: 22, color: palette.ink, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 4},
  track: {height: 4, borderRadius: 2, backgroundColor: palette.line, overflow: 'hidden'},
  fill: {height: 4, backgroundColor: palette.accent},
});
