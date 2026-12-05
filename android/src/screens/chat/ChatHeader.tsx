import React from 'react';
import {Animated, Pressable, StyleSheet, Text, View} from 'react-native';
import {amount, usePress} from '../../motion';
import {palette} from '../../theme';
import {Icon} from '../../ui';
import {CHAT, FADE_STEPS, withAlpha} from './chat-metrics';

/** A soft edge of four 7 dp strips of the ground colour (no gradient library): `top` is solid at its top edge, `bottom` at its bottom edge. Never takes a touch. */
export function FadeEdge({edge, style}: {edge: 'top' | 'bottom'; style?: object}) {
  const steps = edge === 'top' ? FADE_STEPS : [...FADE_STEPS].reverse();
  return <View pointerEvents="none" style={[s.fade, style]}>{steps.map((alpha, index) => <View key={index} style={{height: CHAT.fadeH / FADE_STEPS.length, backgroundColor: withAlpha(palette.bg, alpha)}}/>)}</View>;
}

function Round({name, label, onPress}: {name: 'arrow-left' | 'more'; label: string; onPress: () => void}) {
  const press = usePress(amount.tapScale);
  return <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={4} onPress={onPress} onPressIn={press.onPressIn} onPressOut={press.onPressOut}>
    {({pressed}) => <Animated.View style={[s.round, pressed && {backgroundColor: palette.sunken}, {transform: [{scale: press.scale}]}]}><Icon name={name} size={22} color={palette.ink}/></Animated.View>}
  </Pressable>;
}

/**
 * The conversation's header: 56 dp, no line and no panel colour of its own, two round 40 dp buttons and the title between them in the
 * centre. It floats over the feed (the screen puts it first); under it a soft edge lets the messages slip away. `fade` off when the
 * screen puts its own rows right under the header (search, the task card).
 */
export function ChatHeader({title, subtitle, onBack, right, onMore, onTitlePress, fade = true}: {title: string; subtitle?: string; onBack?: () => void; right?: React.ReactNode; onMore?: (() => void) | null; onTitlePress?: () => void; fade?: boolean}) {
  const heading = <View style={s.center}>
    <Text numberOfLines={1} maxFontSizeMultiplier={1.3} accessibilityRole="header" style={s.title}>{title}</Text>
    {subtitle ? <Text testID="subtitle" numberOfLines={1} maxFontSizeMultiplier={1.3} style={s.subtitle}>{subtitle}</Text> : null}
  </View>;
  return <View style={s.wrap}>
    <View style={s.bar}>
      {onBack ? <Round name="arrow-left" label="Назад" onPress={onBack}/> : <View style={s.spacer}/>}
      {onTitlePress ? <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onTitlePress} style={s.grow}>{heading}</Pressable> : <View style={s.grow}>{heading}</View>}
      {right ? <View style={s.right}>{right}</View> : null}
      {onMore ? <Round name="more" label="Меню беседы" onPress={onMore}/> : <View style={s.spacer}/>}
    </View>
    {fade ? <FadeEdge edge="top" style={s.under}/> : null}
  </View>;
}

const s = StyleSheet.create({
  fade: {position: 'absolute', left: 0, right: 0, height: CHAT.fadeH},
  under: {top: CHAT.headerH},
  wrap: {position: 'absolute', top: 0, left: 0, right: 0, zIndex: 2},
  bar: {height: CHAT.headerH, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, backgroundColor: palette.bg},
  round: {width: CHAT.btn, height: CHAT.btn, borderRadius: CHAT.btn / 2, backgroundColor: palette.surfaceAlt, alignItems: 'center', justifyContent: 'center'},
  spacer: {width: CHAT.btn},
  grow: {flex: 1, minWidth: 0, justifyContent: 'center'},
  center: {alignItems: 'center', justifyContent: 'center'},
  title: {fontSize: 16, lineHeight: 22, fontWeight: '600', color: palette.ink, textAlign: 'center'},
  subtitle: {fontSize: 13, lineHeight: 18, color: palette.muted, textAlign: 'center'},
  right: {flexDirection: 'row', alignItems: 'center', flexShrink: 0},
});
