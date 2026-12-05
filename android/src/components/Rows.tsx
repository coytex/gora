import React from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {palette, radius} from '../theme';
import {Icon, type IconName} from '../ui';
import type {DotKind} from '../gora/attention';

/**
 * The notebook look in four small pieces: hairline rows (no cards, no boxes), a status dot, an icon tile and a quiet section label.
 * Status colours only ever colour a 8 px dot or a word, never a filled shape.
 */
const DOT: Record<DotKind, string> = {waiting: palette.warning, failed: palette.danger, running: palette.accent, done: palette.success, idle: palette.subtle};
export const dotColor = (kind: DotKind) => DOT[kind];

export function StatusDot({kind, size = 8}: {kind: DotKind; size?: number}) {
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{width: size, height: size, borderRadius: size / 2, backgroundColor: DOT[kind]}}/>;
}

export function IconMark({icon, size = 40}: {icon: IconName; size?: number}) {
  return <View style={[s.mono, {width: size, height: size, borderRadius: radius.md}]}><Icon name={icon} size={size * .5} color={palette.ink}/></View>;
}

/** «Проекты», «Беседы», «Ждёт тебя»: sentence case, quiet, with an optional action on the right. */
export function SectionLabel({title, count, right}: {title: string; count?: number; right?: React.ReactNode}) {
  return <View style={s.section}><Text accessibilityRole="header" style={s.sectionText}>{title}{count !== undefined ? <Text style={s.sectionCount}>  {count}</Text> : null}</Text>{right}</View>;
}

export {HairRow} from './HairRow';

const s = StyleSheet.create({
  mono: {backgroundColor: palette.surfaceAlt, alignItems: 'center', justifyContent: 'center'},
  monoText: {fontWeight: '600', color: palette.ink},
  section: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, paddingLeft: 16, paddingRight: 8, paddingTop: 12},
  sectionText: {fontSize: 13, lineHeight: 18, fontWeight: '600', color: palette.muted},
  sectionCount: {fontWeight: '400', color: palette.subtle},
});
