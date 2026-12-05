import React, {useEffect, useRef, useState} from 'react';
import {Animated, Pressable, StyleSheet, Text} from 'react-native';
import {Icon} from '../icons';
import {reconnect, useSession} from '../gora/session';
import {connectionBanner, type ConnectionBanner} from '../gora/shell-state';
import {RETRY_VISIBLE_MS} from '../gora/reconnect-view';
import {spring, tween} from '../motion';
import {palette} from '../theme';

/** The strip grows to its text (two lines under a large font): its height is animated as a ceiling, not a fixed number. */
const CEILING = 96;

/**
 * The one place the link is described (A30 item 1): a thin strip under a root's header, only while something is wrong — no network,
 * the server does not answer, or it is reconnecting. A glyph, one line, a text button with a word on the right; a tap on the strip
 * itself does nothing. It comes in with `smooth`, and leaves in 126 ms once the link is back. Nothing else in the app says «нет связи».
 */
export function ConnectionStrip() {
  const session = useSession();
  const banner = connectionBanner(session), connecting = banner?.kind === 'connecting' && !banner.action;
  const waited = useWaited(connecting, RETRY_VISIBLE_MS);
  // D3: «Подключаемся…» never hides the retry for longer than RETRY_VISIBLE_MS, and not at all while a failed attempt is behind it (an outage).
  const shown = banner && connecting && (waited || !!session.problem) ? {...banner, action: 'Повторить'} : banner;
  return <StripView banner={shown} onRetry={() => void reconnect()}/>;
}
/** True once [on] has been true for [ms] without a break. */
export function useWaited(on: boolean, ms: number): boolean {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!on) {setWaited(false); return;}
    const timer = setTimeout(() => setWaited(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return waited;
}

export function StripView({banner, onRetry}: {banner: ConnectionBanner | null; onRetry: () => void}) {
  const [shown, setShown] = useState<ConnectionBanner | null>(banner), progress = useRef(new Animated.Value(banner ? 1 : 0)).current;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {first.current = false; if (banner) return;}
    if (banner) {setShown(banner); spring(progress, 1, 'smooth', {native: false}).start(); return;}
    const out = tween(progress, 0, 'toastExit', {native: false});
    out.start(({finished}) => {if (finished) setShown(null);});
    return () => out.stop();
  }, [banner, progress]);
  if (!shown) return null;
  return <Animated.View accessibilityLiveRegion="polite" style={[s.strip, {maxHeight: progress.interpolate({inputRange: [0, 1], outputRange: [0, CEILING]}), opacity: progress}]}>
    <Icon name={shown.kind === 'offline' ? 'wifi-off' : shown.kind === 'server' ? 'alert' : 'refresh'} size={16} color={palette.muted}/>
    <Text numberOfLines={2} style={s.text}>{shown.text}</Text>
    {shown.action ? <Pressable accessibilityRole="button" accessibilityLabel={shown.action} hitSlop={8} onPress={onRetry} style={s.action}><Text style={s.link}>{shown.action}</Text></Pressable> : null}
  </Animated.View>;
}

const s = StyleSheet.create({
  strip: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingLeft: 16, paddingRight: 4, overflow: 'hidden', borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg},
  text: {flex: 1, fontSize: 13, lineHeight: 17, color: palette.muted},
  action: {minHeight: 44, justifyContent: 'center', paddingHorizontal: 10},
  link: {fontSize: 13, fontWeight: '600', color: palette.accent},
});
