import React, {useEffect, useRef, useState} from 'react';
import {Animated, PixelRatio, Pressable, StyleSheet, Text, View} from 'react-native';
import {Icon, type IconName} from '../icons';
import {SlidingIndicator, amount, metrics, spring, usePress, useSlots} from '../motion';
import {Roll} from './Roll';
import {palette, radius} from '../theme';
import {Chip, ChipRow} from '../ui-base';

export {SlidingIndicator};

/** A segment of the project row: a glyph of its own, its word only while it is the active one. */
export type SegmentItem<T extends string = string> = {id: T; icon: IconName; label: string; /** a dot for a decision that waits, a number for a count */ badge?: boolean | number; /** the accessible name when it says more than the word («Задачи, ждут вас: 2») */ accessibilityLabel?: string};
const SEG_PAD = 3, SEG_ITEM = 34, SEG_MIN = 44;
/**
 * The pill row of a screen with several parts (project: Чат · Задачи · Превью · Изменения · Проект), 40 dp tall. One track with a pill
 * that slides to the active segment (`snap`); the active one shows its glyph and word, the rest are glyphs only (their word is the
 * accessibility label). The active segment grows and the others give way, by one position value, so the widths always add up to the
 * track. A segment that is not available is simply not in `items`. Under Reduce motion the pill jumps.
 */
export function Segments<T extends string>({items, value, onChange}: {items: SegmentItem<T>[]; value: T; onChange: (id: T) => void}) {
  const count = items.length, active = Math.max(0, items.findIndex(item => item.id === value));
  const [width, setWidth] = useState(0), pos = useRef(new Animated.Value(active)).current, placed = useRef(false);
  const inner = width - SEG_PAD * 2;
  // the active width: glyph + gap + the longest word (at most 1.15× the font) + padding; never so wide that the others drop under 44 dp
  const longest = items.reduce((m, item) => Math.max(m, item.label.length), 0);
  const need = 16 + 20 + 6 + Math.ceil(longest * 7.4 * Math.min(PixelRatio.getFontScale(), metrics.labelScale));
  const grown = count > 1 ? Math.max(SEG_MIN, Math.min(Math.max(need, inner / count), inner - (count - 1) * SEG_MIN)) : inner;
  const base = count > 1 ? (inner - grown) / (count - 1) : inner;
  useEffect(() => {
    if (inner <= 0) return;
    if (!placed.current) {placed.current = true; pos.setValue(active); return;}
    const animation = spring(pos, active, 'snap', {native: false});
    animation.start();
    return () => animation.stop();
  }, [active, inner > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const measured = inner > 0 && count > 1;
  const track = (index: number) => measured ? {width: pos.interpolate({inputRange: [index - 1, index, index + 1], outputRange: [base, grown, base], extrapolate: 'clamp'})} : {flex: 1};
  return <View accessibilityRole="tablist" onLayout={event => setWidth(Math.round(event.nativeEvent.layout.width))} style={sg.track}>
    {measured ? <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[sg.pill, {width: grown, left: Animated.add(SEG_PAD, Animated.multiply(pos, base))}]}/> : null}
    {items.map((item, index) => <SegmentButton key={item.id} item={item} selected={index === active} sizing={track(index)} grown={measured ? pos.interpolate({inputRange: [index - 1, index, index + 1], outputRange: [0, 1, 0], extrapolate: 'clamp'}) : null} onPress={() => onChange(item.id)}/>)}
  </View>;
}
function SegmentButton<T extends string>({item, selected, sizing, grown, onPress}: {item: SegmentItem<T>; selected: boolean; sizing: object; grown: Animated.AnimatedInterpolation<number> | null; onPress: () => void}) {
  const press = usePress(amount.tapScale);
  const count = typeof item.badge === 'number' ? item.badge : 0, dot = item.badge === true || count > 0;
  return <Animated.View style={[sg.slot, sizing]}>
    <Pressable accessibilityRole="tab" accessibilityLabel={item.accessibilityLabel ?? (dot && count > 0 ? `${item.label}: ${count}` : item.label)} accessibilityState={{selected}} onPress={onPress} onPressIn={press.onPressIn} onPressOut={press.onPressOut} style={sg.item}>
      <Animated.View style={[sg.content, {transform: [{scale: press.scale}]}]}>
        <View>
          <Icon name={item.icon} size={20} color={selected ? palette.ink : palette.muted} strokeWidth={1.75}/>
          {dot ? <View style={sg.dot}/> : null}
        </View>
        {selected ? <Animated.Text numberOfLines={1} maxFontSizeMultiplier={metrics.labelScale} style={[sg.label, grown ? {opacity: grown} : null]}>{item.label}</Animated.Text> : null}
      </Animated.View>
    </Pressable>
  </Animated.View>;
}

/** A choice of two to four short words. */
export type SegmentedOption<T extends string = string> = {value: T; label: string; count?: number; /** a small glyph before the word (the theme: phone, sun, moon) */ icon?: IconName};
/**
 * The text segmented control: a track with a selection pill that slides under the labels with `snap`, counts that roll. With three
 * or more options and a large font (above 1.3×) it becomes a row of chips that scrolls sideways, so no word is cut.
 */
export function Segmented<T extends string>({options, value, onChange, compactLabels = false}: {options: SegmentedOption<T>[]; value: T; onChange: (value: T) => void; /** options with a glyph keep their word only while selected (the word of the others is the accessibility label) */ compactLabels?: boolean}) {
  const {slots, onLayout} = useSlots(options.length), index = Math.max(0, options.findIndex(option => option.value === value));
  if (options.length >= 3 && PixelRatio.getFontScale() > 1.3) return <ChipRow>{options.map(option => <Chip key={option.value} label={option.label} icon={option.icon} count={option.count} selected={option.value === value} onPress={() => onChange(option.value)}/>)}</ChipRow>;
  return <View accessibilityRole="tablist" style={sm.track}>
    <SlidingIndicator slots={slots} index={index} shape="pill" color={palette.surface} style={sm.pill} inset={0}/>
    {options.map((option, position) => {
      const selected = option.value === value;
      return <Pressable key={option.value} accessibilityRole="tab" accessibilityLabel={option.label} accessibilityState={{selected}} onLayout={onLayout(position)} onPress={() => onChange(option.value)} style={sm.item}>
        {option.icon ? <Icon name={option.icon} size={16} color={selected ? palette.ink : palette.muted} strokeWidth={selected ? 2 : 1.7}/> : null}
        {compactLabels && option.icon && !selected ? null : <Text numberOfLines={1} style={[sm.text, selected && sm.textSelected]}>{option.label}</Text>}
        {option.count ? <Roll value={option.count} style={[sm.count, selected && sm.textSelected]}/> : null}
      </Pressable>;
    })}
  </View>;
}

const sg = StyleSheet.create({
  track: {flexDirection: 'row', alignSelf: 'stretch', padding: SEG_PAD, borderRadius: radius.lg + SEG_PAD, backgroundColor: palette.tinted, height: SEG_ITEM + SEG_PAD * 2},
  pill: {position: 'absolute', top: SEG_PAD, bottom: SEG_PAD, borderRadius: radius.lg, backgroundColor: palette.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  slot: {height: SEG_ITEM, overflow: 'hidden'},
  item: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  content: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6},
  label: {fontSize: 13, lineHeight: 17, fontWeight: '600', color: palette.ink},
  dot: {position: 'absolute', top: -2, right: -3, width: 8, height: 8, borderRadius: 4, backgroundColor: palette.accent, borderWidth: 1.5, borderColor: palette.tinted},
});
const sm = StyleSheet.create({
  track: {flexDirection: 'row', alignSelf: 'stretch', padding: 3, borderRadius: radius.md + 3, backgroundColor: palette.tinted, minHeight: 44},
  pill: {top: 3, bottom: 3, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  item: {flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 38, paddingHorizontal: 10},
  text: {fontSize: 14, fontWeight: '500', color: palette.muted}, textSelected: {color: palette.ink, fontWeight: '600'},
  count: {fontSize: 12, fontWeight: '700', color: palette.subtle},
});
