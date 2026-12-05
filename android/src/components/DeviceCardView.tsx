import React, {useEffect, useRef, useState} from 'react';
import {Image, StyleSheet, Switch, Text, View} from 'react-native';
import {Icon, useToast, type IconName} from '../ui';
import {palette, radius} from '../theme';
import {device} from '../gora/device';
import {appIcon, type DeviceCard} from '../gora/voice';

const KIND_ICON: Record<DeviceCard['kind'], IconName> = {alarm: 'clock', timer: 'clock', call: 'phone', message: 'comment', event: 'calendar', navigation: 'target', contact: 'user', media: 'volume', setting: 'settings', app: 'apps', generic: 'sparkles'};
/** A toggle's input flips the thing it names; when it carries an explicit boolean, that boolean follows the switch. */
const withState = (input: Record<string, unknown>, on: boolean) => {
  const key = ['enabled', 'on', 'active', 'enable'].find(name => typeof input[name] === 'boolean');
  return key ? {...input, [key]: on} : input;
};

/** Result card of a device action (alarm, timer, call…) in the app's card style: app row, big value, subtitle, live switch. */
export function DeviceCardView({card}: {card: DeviceCard}) {
  const toast = useToast();
  const [icon, setIcon] = useState<string | null>(null), [on, setOn] = useState(!!card.toggle?.on), [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => {alive.current = false;}, []);
  useEffect(() => {
    if (!card.appPackage) return;
    let cancelled = false;
    void appIcon(card.appPackage, 64).then(uri => {if (!cancelled) setIcon(uri);}).catch(() => {});
    return () => {cancelled = true;};
  }, [card.appPackage]);
  useEffect(() => {setOn(!!card.toggle?.on);}, [card.toggle?.on]);

  const flip = async (next: boolean) => {
    if (!card.toggle || busy) return;
    setOn(next); setBusy(true);
    const result = await device.action(withState(card.toggle.input, next));
    if (!alive.current) return;
    setBusy(false);
    if (!result.ok) {setOn(!next); toast.show(result.chip || 'Не удалось выполнить действие', 'error');}
  };
  const description = [card.appLabel, card.title, card.value, card.subtitle].filter(Boolean).join(', ');
  return <View style={s.card} accessible accessibilityLabel={description}>
    <View style={s.top}>
      {icon ? <Image source={{uri: icon}} style={s.appIcon} accessibilityIgnoresInvertColors/> : <View style={s.fallback}><Icon name={KIND_ICON[card.kind] ?? 'sparkles'} size={13} color={palette.accentInk}/></View>}
      <Text style={s.app} numberOfLines={1}>{card.appLabel}</Text>
    </View>
    <View style={s.body}>
      <View style={s.texts}>
        {card.title ? <Text style={s.title} numberOfLines={1}>{card.title}</Text> : null}
        <Text style={s.value} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={.7}>{card.value}</Text>
        {card.subtitle ? <Text style={s.subtitle} numberOfLines={1}>{card.subtitle}</Text> : null}
      </View>
      {card.toggle ? <Switch value={on} onValueChange={next => void flip(next)} disabled={busy} accessibilityLabel={on ? 'Выключить' : 'Включить'}
        trackColor={{true: palette.accent, false: palette.lineStrong}} thumbColor="#FFFFFF"/> : null}
    </View>
  </View>;
}

const s = StyleSheet.create({
  card: {backgroundColor: palette.tinted, borderRadius: radius.xl, paddingHorizontal: 14, paddingVertical: 12, gap: 8},
  top: {flexDirection: 'row', alignItems: 'center', gap: 8},
  appIcon: {width: 20, height: 20, borderRadius: 6},
  fallback: {width: 20, height: 20, borderRadius: 6, backgroundColor: palette.accentSoft, alignItems: 'center', justifyContent: 'center'},
  app: {flex: 1, fontSize: 12.5, lineHeight: 16, fontWeight: '600', color: palette.muted},
  body: {flexDirection: 'row', alignItems: 'center', gap: 12},
  texts: {flex: 1, minWidth: 0},
  title: {fontSize: 13.5, lineHeight: 18, color: palette.muted, marginBottom: 1},
  value: {fontSize: 28, lineHeight: 34, color: palette.ink, fontWeight: '700', letterSpacing: -.4},
  subtitle: {fontSize: 13.5, lineHeight: 18, color: palette.muted},
});
