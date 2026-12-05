import React from 'react';
import {Animated, PixelRatio, Pressable, StyleSheet, Text, View} from 'react-native';
import {Icon, type IconName} from '../icons';
import {amount, usePress} from '../motion';
import {palette} from '../theme';

/** At this font scale and above a row keeps its words: titles and lines take two lines instead of being cut with «…». */
const LARGE_FONT = 1.3;
/** Lines a title may take: `lines` normally, at least two when the font is large (320 dp with 1.3× must not cut the words). */
export const titleLines = (lines: number, fontScale: number) => fontScale >= LARGE_FONT ? Math.max(lines, 2) : lines;

/**
 * One list row without a card: a leading slot (or a monochrome `icon`, 22 dp, each item its own glyph), a title, one muted line,
 * a trailing slot (or a `value` and a chevron). A hairline above the text (the indent starts at the text, not at the glyph), none
 * above the first row. `lines` is how many lines the title may take (default 1; two when the font is large), `lineLines` the same
 * for the muted line. A row you can press dips to .98 with the shared `press` spring and takes a quiet background; its target is
 * at least 44 dp.
 */
export function HairRow({leading, icon, title, line, lineTone, trailing, value, chevron = false, onPress, onLongPress, label, first = false, titleStrong = false, danger = false, disabled = false, lines = 1, lineLines = 1, lineIcon, titleNode, actions, onAction, leadWidth}: {leadWidth?: number; actions?: ReadonlyArray<{name: string; label: string}>; onAction?: (name: string) => void; leading?: React.ReactNode; icon?: IconName; title: string; line?: string; lineTone?: 'muted' | 'danger' | 'warning' | 'accent'; trailing?: React.ReactNode; value?: string; chevron?: boolean; onPress?: () => void; onLongPress?: () => void; label?: string; first?: boolean; titleStrong?: boolean; danger?: boolean; disabled?: boolean; lines?: number; lineLines?: number; /** a small glyph before the muted line (the pin of a pinned row) */ lineIcon?: IconName; /** replaces the title (the inline rename field of the selection mode) */ titleNode?: React.ReactNode}) {
  const press = usePress(amount.pressScale), scale = PixelRatio.getFontScale();
  const lead = leading ?? (icon ? <Icon name={icon} size={22} color={danger ? palette.danger : palette.muted} strokeWidth={1.7}/> : null);
  const body = <>
    {lead ? <View style={[s.lead, leadWidth ? {width: leadWidth} : null]}>{lead}</View> : <View style={s.leadGap}/>}
    <View style={[s.main, first && s.mainFirst]}>
      <View style={s.text}>
        {titleNode ?? <Text numberOfLines={titleLines(lines, scale)} style={[s.title, titleStrong && s.titleStrong, danger && {color: palette.danger}, disabled && s.disabled]}>{title}</Text>}
        {line ? <View style={s.lineRow}>
          {lineIcon ? <View style={s.lineIcon}><Icon name={lineIcon} size={13} color={palette.muted} strokeWidth={1.8}/></View> : null}
          <Text numberOfLines={titleLines(lineLines, scale)} style={[s.line, s.lineText, lineTone === 'danger' && {color: palette.danger}, lineTone === 'warning' && {color: palette.warning}, lineTone === 'accent' && {color: palette.accent}, disabled && s.disabled]}>{line}</Text>
        </View> : null}
      </View>
      {value ? <Text numberOfLines={1} style={s.value}>{value}</Text> : null}
      {trailing ?? (chevron ? <Icon name="chevron-right" size={18} color={palette.subtle}/> : null)}
    </View>
  </>;
  const text = label ?? `${title}${line ? `. ${line}` : ''}`;
  if (!onPress && !onLongPress) return <View accessible accessibilityLabel={text} style={s.row}><View style={s.inner}>{body}</View></View>;
  return <Pressable accessibilityRole="button" accessibilityLabel={text} accessibilityState={{disabled}} accessibilityActions={actions ? [...actions] : undefined} onAccessibilityAction={event => onAction?.(event.nativeEvent.actionName)} disabled={disabled} onPress={onPress} onLongPress={onLongPress} onPressIn={press.onPressIn} onPressOut={press.onPressOut} delayLongPress={350}
    style={({pressed}) => [s.row, pressed && {backgroundColor: palette.surfaceAlt}]}><Animated.View style={[s.inner, {transform: [{scale: press.scale}]}]}>{body}</Animated.View></Pressable>;
}

const s = StyleSheet.create({
  row: {minHeight: 56, overflow: 'hidden'},
  inner: {flexDirection: 'row', alignItems: 'center', paddingLeft: 16, minHeight: 56},
  lead: {width: 40, marginRight: 12, alignItems: 'center', justifyContent: 'center'},
  leadGap: {width: 0},
  main: {flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingVertical: 8, paddingRight: 16, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  mainFirst: {borderTopWidth: 0},
  text: {flex: 1, minWidth: 0},
  title: {fontSize: 16, lineHeight: 21, color: palette.ink},
  titleStrong: {fontWeight: '600'},
  line: {fontSize: 13.5, lineHeight: 18, color: palette.muted, marginTop: 1},
  lineRow: {flexDirection: 'row', alignItems: 'flex-start'},
  lineIcon: {height: 19, marginTop: 1, marginRight: 4, justifyContent: 'center'},
  lineText: {flex: 1, minWidth: 0},
  value: {fontSize: 14, color: palette.muted, maxWidth: 140},
  disabled: {opacity: .45},
});
