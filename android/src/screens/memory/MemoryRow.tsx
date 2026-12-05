import React from 'react';
import {Animated, PixelRatio, Pressable, StyleSheet, Text, View, useWindowDimensions} from 'react-native';
import {amount, usePress} from '../../motion';
import {palette} from '../../theme';
import {memoryKindWord, memoryLine, memoryLinkCount} from '../../gora/memory';
import type {MemoryItem} from '../../gora/contracts';

/**
 * One node of D29: the kind as a word on the left, the title (up to two lines) and the first line of what is known (two lines, muted),
 * «связей 3» on the right. On a narrow screen or with a large font the number moves under the title (320 dp). A row you press dips to
 * .98 and takes a quiet background; the actions of the long press are repeated as the row's accessibility actions (ОП-8).
 */
export const NODE_ACTIONS_A11Y = (labels: ReadonlyArray<{name: string; label: string}>) => labels.map(({name, label}) => ({name, label}));
export function MemoryRow({item, first, onPress, onLongPress, actions, onAction}: {item: MemoryItem; first?: boolean; onPress: () => void; onLongPress?: () => void; actions?: ReadonlyArray<{name: string; label: string}>; onAction?: (name: string) => void}) {
  const press = usePress(amount.pressScale), {width} = useWindowDimensions(), compact = width <= 340 || PixelRatio.getFontScale() >= 1.3;
  const links = memoryLinkCount(item), line = memoryLine(item), kind = memoryKindWord(item.kind);
  const title = item.title?.trim() || 'Без названия';
  return <Pressable accessibilityRole="button" accessibilityLabel={`${kind ? kind + '. ' : ''}${title}${links ? '. ' + links : ''}`} accessibilityActions={actions ? NODE_ACTIONS_A11Y(actions) : undefined}
    onAccessibilityAction={event => onAction?.(event.nativeEvent.actionName)} onPress={onPress} onLongPress={onLongPress} delayLongPress={350} onPressIn={press.onPressIn} onPressOut={press.onPressOut}
    style={({pressed}) => [s.row, pressed && {backgroundColor: palette.surfaceAlt}]}>
    <Animated.View style={[s.inner, {transform: [{scale: press.scale}]}]}>
      {!compact ? <Text numberOfLines={1} ellipsizeMode="tail" style={s.kind}>{kind}</Text> : null}
      <View style={[s.main, first && s.mainFirst]}>
        <View style={s.text}>
          {compact && kind ? <Text numberOfLines={1} style={s.kindInline}>{kind}</Text> : null}
          <Text numberOfLines={2} style={s.title}>{title}</Text>
          {line ? <Text numberOfLines={2} style={s.line}>{line}</Text> : null}
          {compact && links ? <Text style={s.links}>{links}</Text> : null}
        </View>
        {!compact && links ? <Text style={s.links}>{links}</Text> : null}
      </View>
    </Animated.View>
  </Pressable>;
}
const s = StyleSheet.create({
  row: {minHeight: 64, overflow: 'hidden'},
  inner: {flexDirection: 'row', paddingLeft: 16, minHeight: 64},
  kind: {width: 92, paddingTop: 14, paddingRight: 8, fontSize: 12, lineHeight: 16, fontWeight: '600', color: palette.muted},
  kindInline: {fontSize: 12, lineHeight: 16, fontWeight: '600', color: palette.muted, marginBottom: 1},
  main: {flex: 1, minWidth: 0, flexDirection: 'row', gap: 10, paddingVertical: 10, paddingRight: 16, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  mainFirst: {borderTopWidth: 0},
  text: {flex: 1, minWidth: 0},
  title: {fontSize: 16, lineHeight: 21, color: palette.ink},
  line: {fontSize: 13.5, lineHeight: 18, color: palette.muted, marginTop: 1},
  links: {fontSize: 13, lineHeight: 18, color: palette.muted, fontVariant: ['tabular-nums']},
});
