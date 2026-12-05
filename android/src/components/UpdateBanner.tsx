import React, {useEffect} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {bannerVisible, updates, useUpdate} from '../gora/update';
import {updateText} from '../gora/update-strings';
import {useNav} from '../nav';
import {UpdateScreen} from '../screens/settings/UpdateScreen';
import {palette, radius} from '../theme';
import {Icon, useToast} from '../ui';

/** The first start of a new version says «Обновлено до …» once (a toast); lives in the shell, nothing is drawn. The banner on Главная is gone: the avatar's dot and the first line of Настройки say there is an update. */
export function UpdatedToast() {
  const toast = useToast(), {state} = useUpdate();
  useEffect(() => {
    if (!state.justUpdated) return;
    toast.show(updateText('updatedTo', {v: state.justUpdated}), 'success');
    void updates.ack();
  }, [state.justUpdated]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/** «Доступно обновление 2.0.0-beta.39» on Home; the first start of a new version also shows «Обновлено до …» once. Renders nothing otherwise. */
export function UpdateBanner() {
  const nav = useNav(), toast = useToast(), {state} = useUpdate();
  useEffect(() => {
    if (!state.justUpdated) return;
    toast.show(updateText('updatedTo', {v: state.justUpdated}), 'success');
    void updates.ack();
  }, [state.justUpdated]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!bannerVisible(state) || !state.available) return null;
  return <Pressable accessibilityRole="button" onPress={() => nav.push(<UpdateScreen/>)} style={s.banner}>
    <Icon name="download" size={20} color={palette.accent}/>
    <View style={s.text}>
      <Text numberOfLines={1} style={s.title}>{`${updateText('available')} ${state.available.version}`}</Text>
      <Text numberOfLines={1} style={s.sub}>{state.state === 'downloading' ? updateText('downloading', {pct: Math.round(state.progress * 100)}) : state.state === 'ready' ? updateText('ready') : updateText('bannerAction')}</Text>
    </View>
    <Icon name="chevron-right" size={18} color={palette.subtle}/>
  </Pressable>;
}

const s = StyleSheet.create({
  banner: {flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, marginHorizontal: 16, marginTop: 12, borderRadius: radius.lg, backgroundColor: palette.accentSoft},
  text: {flex: 1},
  title: {fontSize: 15, fontWeight: '600', color: palette.ink},
  sub: {fontSize: 13, color: palette.muted},
});
