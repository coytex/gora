import React, {useState} from 'react';
import {PixelRatio, Pressable, StyleSheet, Text, View, type LayoutChangeEvent} from 'react-native';
import {palette, radius} from '../../../theme';
import {HairRow, Icon, IconButton, Segmented} from '../../../ui';
import type {SegmentedOption} from '../../../components/Segments';

/**
 * The pieces the pages of «Голос и ассистент» and the other phone pages share: a choice that is a segmented control while its words
 * fit and radio rows when they do not (320 dp, a large font), a stepper with a name above it when the font is large, a play button
 * that is a pause while a sample sounds, a mono-weight value row.
 */
const CHAR = 7.6, PAD = 22;
/**
 * Does a row of words fit this width at the current font scale? The segments of a `Segmented` are equal, so the longest word decides:
 * every segment needs its letters and a little air.
 */
export function wordsFit(labels: string[], width: number, fontScale = PixelRatio.getFontScale()): boolean {
  const longest = Math.max(0, ...labels.map(label => label.length));
  return labels.length * (longest * CHAR + PAD) * fontScale <= width;
}

/** One row of a radio group: the name, an optional pill and line, a check on the chosen one. */
export function RadioRow({title, line, pill, selected, disabled, first, onPress}: {title: string; line?: string; pill?: string; selected: boolean; disabled?: boolean; first?: boolean; onPress: () => void}) {
  return <HairRow first={first} title={title} line={line} lines={2} lineLines={3} disabled={disabled} label={`${title}${pill ? `, ${pill}` : ''}${line ? `. ${line}` : ''}`}
    onPress={onPress} trailing={<View style={st.radioEnd}>{pill ? <Text style={st.pill}>{pill}</Text> : null}{selected ? <Icon name="check" size={20} color={palette.accent} strokeWidth={2.2}/> : <View style={{width: 20}}/>}</View>}/>;
}

/** A choice of two to four short words: a `Segmented` while the words fit, radio rows when they do not. */
export function Choice<T extends string>({options, value, onChange, disabled, label}: {options: Array<SegmentedOption<T> & {line?: string}>; value: T; onChange: (value: T) => void; disabled?: boolean; label: string}) {
  const [width, setWidth] = useState<number | null>(null);
  const icons = options.every(option => option.icon);
  // The container is measured with its 16 dp gutters and the 3 dp padding of the track on both sides.
  const fits = width === null || wordsFit(options.map(option => option.label + (option.icon ? '··' : '')), width - 38);
  const measure = (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width);
  // Plain words that do not fit, and any group of three under a large font, become radio rows; words with a glyph shrink to glyphs
  // (the word stays on the chosen one).
  const radios = (!fits && !icons) || (options.length >= 3 && PixelRatio.getFontScale() > 1.3);
  if (radios) return <View accessibilityLabel={label} accessibilityRole="radiogroup">
    <View onLayout={measure} style={{height: 0}}/>
    {options.map((option, index) => <RadioRow key={option.value} first={index === 0} title={option.label} line={option.line} selected={option.value === value} disabled={disabled} onPress={() => onChange(option.value)}/>)}
  </View>;
  return <View onLayout={measure} pointerEvents={disabled ? 'none' : 'auto'} style={[st.seg, disabled && {opacity: .5}]}><Segmented options={options} value={value} onChange={onChange} compactLabels={!fits}/></View>;
}

/** «− 1,6 с +» in 40-dp round buttons with a 48-dp reach; with a large font it goes under the name. */
export function ValueStepper({value, label, lessLabel, moreLabel, canLess, canMore, onLess, onMore}: {value: string; label: string; lessLabel: string; moreLabel: string; canLess: boolean; canMore: boolean; onLess: () => void; onMore: () => void}) {
  return <View style={st.stepper} accessibilityLabel={`${label}: ${value}`}>
    <IconButton name="chevron-left" label={lessLabel} variant="tonal" size={44} disabled={!canLess} onPress={onLess}/>
    <Text style={st.stepValue} accessibilityLiveRegion="polite" accessibilityLabel={`${label} ${value}`}>{value}</Text>
    <IconButton name="chevron-right" label={moreLabel} variant="tonal" size={44} disabled={!canMore} onPress={onMore}/>
  </View>;
}

/** The round «Прослушать» button; `playing` shows a pause glyph (the sample sounds). */
export function PlayButton({label, playing, onPress, size = 40}: {label: string; playing?: boolean; onPress: () => void; size?: number}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{selected: !!playing}} hitSlop={6} onPress={onPress} style={[st.play, {width: size, height: size, borderRadius: size / 2}, playing && {backgroundColor: palette.accentSoft}]}>
    <Icon name={playing ? 'pause' : 'play'} size={18} color={palette.accent}/>
  </Pressable>;
}

/**
 * A row and a round button beside it. The button is a sibling of the row, not inside its pressable (a button inside a button is invalid and
 * confusing for a screen reader); the hairline above runs under both.
 */
export function RowWithButton({first, row, button}: {first?: boolean; row: React.ReactNode; button: React.ReactNode}) {
  return <View style={st.withButton}><View style={st.rowGrow}>{row}</View>{button ? <View style={[st.buttonCell, !first && st.buttonRule]}>{button}</View> : null}</View>;
}
/** A red or amber sentence under a row. */
export function ProblemLine({text, tone = 'danger'}: {text: string; tone?: 'danger' | 'warning'}) {
  return <Text accessibilityRole="alert" style={[st.problem, {color: tone === 'danger' ? palette.danger : palette.warning}]}>{text}</Text>;
}
/** The round letter of a voice. */
export function Letter({name, male}: {name: string; male?: boolean}) {
  return <View style={[st.letter, {backgroundColor: male ? palette.accentSoft : palette.tinted}]}><Text style={st.letterText}>{name.trim().slice(0, 1).toLocaleUpperCase('ru-RU')}</Text></View>;
}

export const st = StyleSheet.create({
  withButton: {flexDirection: 'row', alignItems: 'stretch'},
  rowGrow: {flex: 1, minWidth: 0},
  buttonCell: {justifyContent: 'center', paddingRight: 12},
  buttonRule: {borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  radioEnd: {flexDirection: 'row', alignItems: 'center', gap: 8},
  pill: {fontSize: 12.5, fontWeight: '600', color: palette.accent, backgroundColor: palette.accentSoft, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2, overflow: 'hidden'},
  seg: {paddingHorizontal: 16, paddingVertical: 8},
  stepper: {flexDirection: 'row', alignItems: 'center', gap: 8},
  stepValue: {minWidth: 64, textAlign: 'center', fontSize: 17, fontWeight: '600', color: palette.ink, fontVariant: ['tabular-nums']},
  play: {alignItems: 'center', justifyContent: 'center'},
  problem: {fontSize: 13.5, lineHeight: 19, paddingHorizontal: 16, paddingTop: 6},
  letter: {width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center'},
  letterText: {fontSize: 16, fontWeight: '700', color: palette.accent},
});
