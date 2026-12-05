import React from 'react';
import {ActivityIndicator, Animated, Pressable, StyleSheet, Text, View, type GestureResponderEvent} from 'react-native';
import {amount, usePress} from '../motion';
import {palette} from '../theme';
import {Icon, LockedNote, type IconName} from '../ui';
import {CHAT} from '../screens/chat/chat-metrics';
import {ComposerInput, type PasteRun} from './ComposerInput';

export type ComposerCardProps = {
  value: string; onChangeText: (value: string) => void;
  /** A paste-sized insertion (a key to cut out): see `ComposerInput`. */
  onPaste?: (run: PasteRun) => string | undefined;
  placeholder: string; label: string;
  editable?: boolean; accent?: boolean;
  /** Above the field, inside the card: attachment chips, the «срочно» line, correction chips. */
  top?: React.ReactNode;
  /** «+»; null hides it (Главная before Gora's chat is known). */
  plus: {onPress: () => void; disabled?: boolean; label: string} | null;
  /** Agent · model · effort; null leaves the place empty. */
  pill?: {label: string; icon?: IconName; onPress: () => void; disabled?: boolean; a11yLabel: string} | null;
  mic?: {onPress?: () => void; pressProps?: {onPress?: () => void; onLongPress?: () => void; onPressOut?: () => void; delayLongPress?: number}; listening: boolean; processing: boolean; label: string; hint?: string} | null;
  action: {kind: 'send' | 'stop' | 'urgent' | 'busy'; onPress: () => void; onLongPress?: () => void; disabled?: boolean; label: string; hint?: string};
  /** Extra space under the card (the dock of Главная). */
  lift?: number;
  /** Главная: one row, a 52 dp pill: «+», the field, then the microphone (empty) or the send (text); no model pill. */
  compact?: boolean;
  /** Height of the whole composer, gap included. */
  onHeight?: (height: number) => void;
};

type RoundProps = {label: string; hint?: string; onPress?: () => void; onLongPress?: () => void; onPressIn?: (event: GestureResponderEvent) => void; onPressOut?: (event: GestureResponderEvent) => void; delayLongPress?: number; disabled?: boolean; look: (pressed: boolean) => object; children: React.ReactNode};
/** A round 40 dp button with a 4 dp slop (48 to the finger) and a small dip while pressed. */
function Round({label, hint, onPress, onLongPress, onPressIn, onPressOut, delayLongPress, disabled, look, children}: RoundProps) {
  const press = usePress(amount.tapScale);
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{disabled: !!disabled}} disabled={disabled} hitSlop={4}
    onPress={onPress} onLongPress={onLongPress} delayLongPress={delayLongPress}
    onPressIn={event => {press.onPressIn(); onPressIn?.(event);}} onPressOut={event => {press.onPressOut(); onPressOut?.(event);}} style={s.shrink0}>
    {({pressed}) => <Animated.View style={[s.round, look(pressed), {transform: [{scale: press.scale}]}]}>{children}</Animated.View>}
  </Pressable>;
}

/**
 * The composer of the agent window and of Главная: one rounded card, the field on top (17/24, the placeholder on its first line) and a
 * row under it: «+», the agent · model pill, then the microphone and the round action. The card grows upwards to six lines and scrolls inside.
 */
export function ComposerCard({value, onChangeText, onPaste, placeholder, label, editable = true, accent = false, top, plus, pill, mic, action, lift = 0, onHeight, compact = false}: ComposerCardProps) {
  const off = action.disabled && action.kind !== 'stop';
  if (compact) {
    const showMic = !!mic && off && action.kind === 'send';
    return <View onLayout={onHeight ? event => onHeight(event.nativeEvent.layout.height) : undefined} style={[s.wrap, {paddingBottom: CHAT.composerGap + lift}]}>
      <View style={s.pillCard}>
        {top ? <View style={s.top}>{top}</View> : null}
        <View style={s.oneRow}>
          {plus ? <Round label={plus.label} disabled={plus.disabled} onPress={plus.onPress} look={pressed => [s.plus, pressed && {backgroundColor: palette.sunken}, plus.disabled && s.dim]}>
            <Icon name="plus" size={20} color={palette.ink}/>
          </Round> : null}
          <ComposerInput compact onPaste={onPaste} value={value} onChangeText={onChangeText} placeholder={placeholder} label={label} editable={editable} accent={accent}/>
          {showMic && mic ? <Round label={mic.label} hint={mic.hint} onPress={mic.onPress ?? mic.pressProps?.onPress} onLongPress={mic.pressProps?.onLongPress} onPressOut={mic.pressProps?.onPressOut} delayLongPress={mic.pressProps?.delayLongPress}
            look={pressed => [s.mic, mic.listening && s.micLive, pressed && !mic.listening && {backgroundColor: palette.line}]}>
            {mic.processing ? <ActivityIndicator color={palette.accent} size="small"/> : <Icon name="mic" size={20} color={mic.listening ? palette.onAccent : palette.ink}/>}
          </Round> : <Round label={action.label} hint={action.hint} disabled={action.disabled} onPress={action.onPress} onLongPress={action.onLongPress} delayLongPress={350}
            look={pressed => [s.act, off && s.actOff, pressed && !off && {backgroundColor: palette.accentPressed}, action.disabled && action.kind === 'stop' && {opacity: .6}]}>
            {action.kind === 'stop' ? <View style={s.stop}/>
              : action.kind === 'busy' ? <ActivityIndicator color={off ? palette.muted : palette.onAccent} size="small"/>
              : <Icon name={action.kind === 'urgent' ? 'zap' : 'arrow-up'} size={20} strokeWidth={2.4} color={off ? palette.subtle : palette.onAccent}/>}
          </Round>}
        </View>
      </View>
    </View>;
  }
  return <View onLayout={onHeight ? event => onHeight(event.nativeEvent.layout.height) : undefined} style={[s.wrap, {paddingBottom: CHAT.composerGap + lift}]}>
    <View style={s.card}>
      {top ? <View style={s.top}>{top}</View> : null}
      <ComposerInput onPaste={onPaste} value={value} onChangeText={onChangeText} placeholder={placeholder} label={label} editable={editable} accent={accent}/>
      <View style={s.bar}>
        {plus ? <Round label={plus.label} disabled={plus.disabled} onPress={plus.onPress} look={pressed => [s.plus, pressed && {backgroundColor: palette.sunken}, plus.disabled && s.dim]}>
          <Icon name="plus" size={20} color={palette.ink}/>
        </Round> : null}
        {pill ? <Pressable accessibilityRole="button" accessibilityLabel={pill.a11yLabel} accessibilityState={{disabled: !!pill.disabled}} disabled={pill.disabled} onPress={pill.onPress}
          style={({pressed}) => [s.pill, pressed && {opacity: .7}, pill.disabled && s.dim]}>
          {pill.icon ? <Icon name={pill.icon} size={16} color={palette.muted}/> : null}
          <Text numberOfLines={1} ellipsizeMode="tail" maxFontSizeMultiplier={1.3} style={s.pillText}>{pill.label}</Text>
          <Icon name="chevron-down" size={14} color={palette.muted}/>
        </Pressable> : null}
        <View style={s.spacer}/>
        {mic ? <Round label={mic.label} hint={mic.hint} onPress={mic.onPress ?? mic.pressProps?.onPress} onLongPress={mic.pressProps?.onLongPress} onPressOut={mic.pressProps?.onPressOut} delayLongPress={mic.pressProps?.delayLongPress}
          look={pressed => [s.mic, mic.listening && s.micLive, pressed && !mic.listening && {backgroundColor: palette.line}]}>
          {mic.processing ? <ActivityIndicator color={palette.accent} size="small"/> : <Icon name="mic" size={20} color={mic.listening ? palette.onAccent : palette.ink}/>}
        </Round> : null}
        <Round label={action.label} hint={action.hint} disabled={action.disabled} onPress={action.onPress} onLongPress={action.onLongPress} delayLongPress={350}
          look={pressed => [s.act, off && s.actOff, pressed && !off && {backgroundColor: palette.accentPressed}, action.disabled && action.kind === 'stop' && {opacity: .6}]}>
          {action.kind === 'stop' ? <View style={s.stop}/>
            : action.kind === 'busy' ? <ActivityIndicator color={off ? palette.muted : palette.onAccent} size="small"/>
            : <Icon name={action.kind === 'urgent' ? 'zap' : 'arrow-up'} size={20} strokeWidth={2.4} color={off ? palette.subtle : palette.onAccent}/>}
        </Round>
      </View>
    </View>
  </View>;
}

/** In place of the card for a phone that only reads or an archived chat: the same shape, one muted line. */
export function ComposerLocked({lift = 0}: {lift?: number}) {
  return <View style={[s.wrap, {paddingBottom: CHAT.composerGap + lift}]}><View style={s.locked}><LockedNote/></View></View>;
}

const s = StyleSheet.create({
  wrap: {marginHorizontal: CHAT.composerMargin, paddingTop: 4},
  card: {borderRadius: CHAT.composerRadius, backgroundColor: palette.surfaceAlt, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line, paddingHorizontal: 8, paddingTop: 6, paddingBottom: 8},
  pillCard: {borderRadius: CHAT.composerCompactH / 2, backgroundColor: palette.surfaceAlt, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line, paddingHorizontal: 6, paddingVertical: 6},
  oneRow: {flexDirection: 'row', alignItems: 'flex-end', gap: 4, minHeight: CHAT.btn},
  top: {paddingHorizontal: 4},
  bar: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44},
  shrink0: {flexShrink: 0},
  spacer: {flex: 1},
  round: {width: CHAT.btn, height: CHAT.btn, borderRadius: CHAT.btn / 2, alignItems: 'center', justifyContent: 'center'},
  plus: {borderWidth: StyleSheet.hairlineWidth, borderColor: palette.lineStrong},
  dim: {opacity: .5},
  pill: {flexShrink: 1, minWidth: 0, maxWidth: '62%', height: CHAT.pillH, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, borderRadius: CHAT.pillH / 2, backgroundColor: palette.sunken},
  pillText: {flexShrink: 1, fontSize: 14, lineHeight: 20, fontWeight: '500', color: palette.ink},
  mic: {backgroundColor: palette.sunken},
  micLive: {backgroundColor: palette.accent},
  act: {backgroundColor: palette.accent},
  actOff: {backgroundColor: palette.sunken},
  stop: {width: 14, height: 14, borderRadius: 3, backgroundColor: palette.onAccent},
  locked: {minHeight: 56, justifyContent: 'center', paddingHorizontal: 16, borderRadius: CHAT.composerRadius, backgroundColor: palette.surfaceAlt, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
});
