import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Animated, Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent} from 'react-native';
import {amount, spring, usePress} from '../motion';
import {palette, radius} from '../theme';
import {Roll} from './Roll';

export type ChipOption<T extends string = string> = {value: T; label: string; count?: number};
type Box = {x: number; y: number; w: number; h: number};

/**
 * A row of single-choice chips with one selection pill that slides to the chosen chip with `snap` (§5.8), in a row or — `wrap` — in
 * several rows when the font is large, so the page never scrolls sideways. A chip's count rolls. The first measurement is applied
 * without motion. The pill moves on the JS driver (its left, top, width and height change), it is one small element.
 */
export function SlidingChips<T extends string>({options, value, onChange, wrap = true}: {options: ChipOption<T>[]; value: T; onChange: (value: T) => void; wrap?: boolean}) {
  const boxes = useRef(new Map<string, Box>()).current, [, force] = useState(0), placed = useRef(false);
  const x = useRef(new Animated.Value(0)).current, y = useRef(new Animated.Value(0)).current, w = useRef(new Animated.Value(0)).current, h = useRef(new Animated.Value(0)).current;
  const measured = useCallback((key: string) => (event: LayoutChangeEvent) => {
    const {x: left, y: top, width, height} = event.nativeEvent.layout, known = boxes.get(key);
    if (known && known.x === left && known.y === top && known.w === width && known.h === height) return;
    boxes.set(key, {x: left, y: top, w: width, h: height}); force(count => count + 1);
  }, [boxes]);
  const box = boxes.get(value);
  useEffect(() => {
    if (!box) return;
    if (!placed.current) {placed.current = true; x.setValue(box.x); y.setValue(box.y); w.setValue(box.w); h.setValue(box.h); return;}
    const moves = [x, y, w, h].map((item, index) => spring(item, [box.x, box.y, box.w, box.h][index], 'snap', {native: false}));
    moves.forEach(move => move.start());
    return () => moves.forEach(move => move.stop());
  }, [box?.x, box?.y, box?.w, box?.h]); // eslint-disable-line react-hooks/exhaustive-deps
  const chips = <View style={[s.row, wrap && s.wrap]}>
    {box ? <Animated.View pointerEvents="none" style={[s.pill, {left: x, top: y, width: w, height: h}]}/> : null}
    {options.map(option => <Chip key={option.value} option={option} selected={option.value === value} seated={!!box} onLayout={measured(option.value)} onPress={() => onChange(option.value)}/>)}
  </View>;
  return wrap ? chips : <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">{chips}</ScrollView>;
}

function Chip<T extends string>({option, selected, seated, onPress, onLayout}: {option: ChipOption<T>; selected: boolean; /** the pill is under the selected chip: only then its word turns white */ seated: boolean; onPress: () => void; onLayout: (event: LayoutChangeEvent) => void}) {
  const press = usePress(amount.tapScale), on = selected && seated;
  return <Pressable accessibilityRole="button" accessibilityState={{selected}} accessibilityLabel={option.count !== undefined ? `${option.label}: ${option.count}` : option.label} onLayout={onLayout} onPress={onPress} onPressIn={press.onPressIn} onPressOut={press.onPressOut}>
    <Animated.View style={[s.chip, {transform: [{scale: press.scale}]}]}>
      <Text numberOfLines={1} style={[s.text, on && s.textOn]}>{option.label}</Text>
      {option.count !== undefined ? <Roll value={option.count} style={[s.count, on && s.textOn]}/> : null}
    </Animated.View>
  </Pressable>;
}

const s = StyleSheet.create({
  row: {flexDirection: 'row', alignItems: 'center', gap: 8},
  wrap: {flexWrap: 'wrap'},
  pill: {position: 'absolute', borderRadius: radius.pill, backgroundColor: palette.accent},
  chip: {flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.lineStrong},
  text: {fontSize: 14, lineHeight: 20, fontWeight: '500', color: palette.ink},
  count: {fontSize: 12, lineHeight: 16, fontWeight: '700', color: palette.subtle},
  textOn: {color: palette.onAccent},
});
